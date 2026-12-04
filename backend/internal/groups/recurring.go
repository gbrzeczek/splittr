package groups

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/fx"
	"github.com/gbrzeczek/splittr/backend/internal/push"
)

// Recurring cadences.
const (
	CadenceWeekly  = "weekly"
	CadenceMonthly = "monthly"
	CadenceYearly  = "yearly"
)

// maxCatchUp caps how many missed occurrences of one rule are created in a
// single run (e.g. after the server was down for a long time).
const (
	maxCatchUp                = 24
	maxRecurringRulesPerGroup = 100
	maxRecurringBatches       = 20
	recurringBatchSize        = 100
)

// RecurringRule is a template that creates an expense every week, month or
// year. Occurrence n falls on StartDate + n periods (months and years clamp
// to the last day, keeping the start's day-of-month as the anchor).
type RecurringRule struct {
	ID          string          `json:"id"`
	GroupID     string          `json:"group_id"`
	Template    ExpenseTemplate `json:"template"`
	Cadence     string          `json:"cadence"`
	StartDate   string          `json:"start_date"`
	Occurrences int64           `json:"occurrences"`
	NextRunDate string          `json:"next_run_date"`
	Active      bool            `json:"active"`
	CreatedBy   string          `json:"created_by,omitempty"`
	CreatedAt   int64           `json:"created_at"`
	Version     int64           `json:"version"`
	UpdatedAt   int64           `json:"updated_at"`
	DeletedAt   *int64          `json:"deleted_at"`
}

func toRecurring(r dbq.RecurringRule) RecurringRule {
	var t ExpenseTemplate
	_ = json.Unmarshal([]byte(r.TemplateJson), &t)
	return RecurringRule{
		ID: r.ID, GroupID: r.GroupID, Template: t, Cadence: r.Cadence, StartDate: r.StartDate,
		Occurrences: r.Occurrences, NextRunDate: r.NextRunDate, Active: r.Active != 0, CreatedBy: r.CreatedBy,
		CreatedAt: r.CreatedAt, Version: r.Version, UpdatedAt: r.UpdatedAt, DeletedAt: nullInt(r.DeletedAt),
	}
}

func validCadence(c string) bool {
	return c == CadenceWeekly || c == CadenceMonthly || c == CadenceYearly
}

// Occurrence returns the date of occurrence n of a schedule.
func Occurrence(start, cadence string, n int64) string {
	d, err := time.Parse(time.DateOnly, start)
	if err != nil {
		return start
	}
	switch cadence {
	case CadenceWeekly:
		return d.AddDate(0, 0, int(7*n)).Format(time.DateOnly)
	case CadenceMonthly, CadenceYearly:
		months := int(n)
		if cadence == CadenceYearly {
			months *= 12
		}
		y, m, day := d.Date()
		first := time.Date(y, m, 1, 0, 0, 0, 0, time.UTC).AddDate(0, months, 0)
		last := first.AddDate(0, 1, -1).Day()
		if day > last {
			day = last
		}
		return time.Date(first.Year(), first.Month(), day, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
	}
	return start
}

// firstFrom returns the index of the first occurrence on or after today in O(1)
// time, avoiding per-period iteration inside a SQLite write transaction.
func firstFrom(start, cadence, today string) int64 {
	if start >= today {
		return 0
	}
	s, err1 := time.Parse(time.DateOnly, start)
	t, err2 := time.Parse(time.DateOnly, today)
	if err1 != nil || err2 != nil {
		return 0
	}
	var n int64
	switch cadence {
	case CadenceWeekly:
		days := int64(t.Sub(s) / (24 * time.Hour))
		n = (days + 6) / 7
	case CadenceMonthly:
		months := int64((t.Year()-s.Year())*12 + int(t.Month()-s.Month()))
		if months > 0 {
			n = months - 1
		}
	case CadenceYearly:
		years := int64(t.Year() - s.Year())
		if years > 0 {
			n = years - 1
		}
	default:
		return 0
	}
	for n > 0 && Occurrence(start, cadence, n-1) >= today {
		n--
	}
	for Occurrence(start, cadence, n) < today {
		n++
	}
	return n
}

func (s *Service) today() string { return s.Now().UTC().Format(time.DateOnly) }

func (s *Service) createRecurring(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, error) {
	var p struct {
		GroupID      string          `json:"group_id"`
		Cadence      string          `json:"cadence"`
		StartDate    string          `json:"start_date"`
		Template     ExpenseTemplate `json:"template"`
		BaseCurrency string          `json:"base_currency"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, err
	}
	g, _, err := liveGroup(ctx, q, p.GroupID, user.ID)
	if err != nil {
		return 0, err
	}
	if !validClientID(m.EntityID) {
		return 0, &Error{400, "invalid_id", "Ids must be UUIDv7s.", ""}
	}
	if _, err := q.GetRecurringRule(ctx, m.EntityID); err == nil {
		return 0, &Error{409, "exists", "This recurring expense already exists.", ""}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	existing, err := q.ListGroupRecurringRules(ctx, g.ID)
	if err != nil {
		return 0, err
	}
	liveCount := 0
	for _, r := range existing {
		if !r.DeletedAt.Valid {
			liveCount++
		}
	}
	if liveCount >= maxRecurringRulesPerGroup {
		return 0, &Error{409, "too_many", "A group can have at most 100 recurring expenses.", ""}
	}
	if !validCadence(p.Cadence) {
		return 0, fieldErr("cadence", "invalid", "Choose weekly, monthly or yearly.")
	}
	if !validDate(p.StartDate) {
		return 0, fieldErr("start_date", "invalid", "Enter a date as YYYY-MM-DD.")
	}
	rules, err := newExpenseRules(ctx, q, g)
	if err != nil {
		return 0, err
	}
	p.Template.ExpenseDate = ""
	c, err := rules.validate(ctx, q, m.EntityID, p.Template, false)
	if err != nil {
		return 0, err
	}
	tmpl, _ := json.Marshal(c.t)
	occ := firstFrom(p.StartDate, p.Cadence, s.today())
	now := s.nowMs()
	if err := q.CreateRecurringRule(ctx, dbq.CreateRecurringRuleParams{
		ID: m.EntityID, GroupID: g.ID, TemplateJson: string(tmpl), Cadence: p.Cadence, StartDate: p.StartDate,
		NextRunDate: Occurrence(p.StartDate, p.Cadence, occ), Active: 1, CreatedBy: user.ID, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		return 0, err
	}
	if occ > 0 {
		if err := q.UpdateRecurringRule(ctx, dbq.UpdateRecurringRuleParams{
			TemplateJson: string(tmpl), Cadence: p.Cadence, StartDate: p.StartDate, Occurrences: occ,
			NextRunDate: Occurrence(p.StartDate, p.Cadence, occ), Active: 1, UpdatedAt: now, ID: m.EntityID,
		}); err != nil {
			return 0, err
		}
	}
	r, err := q.GetRecurringRule(ctx, m.EntityID)
	if err != nil {
		return 0, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityRecurring, entityID: r.ID, action: ActionCreate,
		actor: user.ID, after: toRecurring(r), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, err
	}
	n.add(g.ID, seq)
	return seq, nil
}

func recurringForWrite(ctx context.Context, q *dbq.Queries, user dbq.User, id string) (dbq.RecurringRule, dbq.Group, error) {
	r, err := q.GetRecurringRule(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return r, dbq.Group{}, errNotFound()
	}
	if err != nil {
		return r, dbq.Group{}, err
	}
	g, _, err := liveGroup(ctx, q, r.GroupID, user.ID)
	return r, g, err
}

func (s *Service) updateRecurring(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	var p struct {
		Cadence   opt[string]          `json:"cadence"`
		StartDate opt[string]          `json:"start_date"`
		Template  opt[ExpenseTemplate] `json:"template"`
		Active    opt[bool]            `json:"active"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, nil, err
	}
	r, g, err := recurringForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	if r.DeletedAt.Valid {
		return 0, nil, &Error{409, "deleted", "This recurring expense was deleted.", ""}
	}
	before := toRecurring(r)
	cadence, start, t, active := r.Cadence, r.StartDate, before.Template, r.Active != 0
	setIf(&cadence, p.Cadence)
	setIf(&start, p.StartDate)
	setIf(&t, p.Template)
	setIf(&active, p.Active)
	if !validCadence(cadence) {
		return 0, nil, fieldErr("cadence", "invalid", "Choose weekly, monthly or yearly.")
	}
	if !validDate(start) {
		return 0, nil, fieldErr("start_date", "invalid", "Enter a date as YYYY-MM-DD.")
	}
	rules, err := newExpenseRules(ctx, q, g)
	if err != nil {
		return 0, nil, err
	}
	rules.prevCategory = before.Template.CategoryID
	t.ExpenseDate = ""
	c, err := rules.validate(ctx, q, r.ID, t, false)
	if err != nil {
		return 0, nil, err
	}
	occ := r.Occurrences
	// A new schedule, or switching back on, starts from today: missed
	// occurrences are not created after the fact.
	if cadence != r.Cadence || start != r.StartDate || (active && r.Active == 0) {
		occ = firstFrom(start, cadence, s.today())
	}
	conflict, err := s.conflictWith(ctx, q, user, m, r.Version)
	if err != nil {
		return 0, nil, err
	}
	tmpl, _ := json.Marshal(c.t)
	now := s.nowMs()
	act := int64(0)
	if active {
		act = 1
	}
	if err := q.UpdateRecurringRule(ctx, dbq.UpdateRecurringRuleParams{
		TemplateJson: string(tmpl), Cadence: cadence, StartDate: start, Occurrences: occ,
		NextRunDate: Occurrence(start, cadence, occ), Active: act, UpdatedAt: now, ID: r.ID,
	}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetRecurringRule(ctx, r.ID)
	if err != nil {
		return 0, nil, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityRecurring, entityID: r.ID, action: ActionUpdate,
		actor: user.ID, before: before, after: toRecurring(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, conflict, nil
}

func (s *Service) deleteRecurring(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	if err := decodePayload(m.Payload, &struct{}{}); err != nil {
		return 0, nil, err
	}
	r, g, err := recurringForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	restore := m.Op == "restore"
	if r.DeletedAt.Valid != restore {
		return 0, nil, nil
	}
	now := s.nowMs()
	if err := q.SetRecurringRuleDeleted(ctx, dbq.SetRecurringRuleDeletedParams{DeletedAt: sql.NullInt64{Int64: now, Valid: !restore}, UpdatedAt: now, ID: r.ID}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetRecurringRule(ctx, r.ID)
	if err != nil {
		return 0, nil, err
	}
	action := ActionDelete
	if restore {
		action = ActionRestore
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityRecurring, entityID: r.ID, action: action,
		actor: user.ID, before: toRecurring(r), after: toRecurring(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, nil, nil
}

// RunRecurring creates the expenses of every due recurring rule (dated on
// their occurrence, created by no account) and advances the rules. A rule
// whose template no longer validates (e.g. a member was removed) is switched
// off and the change is journaled.
func (s *Service) RunRecurring(ctx context.Context) error {
	today := s.today()
	failed := map[string]bool{}
	for batch := 0; batch < maxRecurringBatches; batch++ {
		rows, err := s.q.ListDueRecurringRules(ctx, today)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		progressed := false
		for _, r := range rows {
			if failed[r.ID] {
				continue
			}
			var n notifications
			err := s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
				return s.runRule(ctx, q, r.ID, today, &n)
			})
			if err != nil {
				failed[r.ID] = true
				s.log.Warn("recurring rule failed", "rule", r.ID, "err", err)
				continue
			}
			progressed = true
			s.flush(&n)
		}
		if len(rows) < recurringBatchSize || !progressed {
			return nil
		}
	}
	return nil
}

func (s *Service) runRule(ctx context.Context, q *dbq.Queries, id, today string, n *notifications) error {
	r, err := q.GetRecurringRule(ctx, id) // re-read inside the transaction
	if err != nil {
		return err
	}
	g, err := q.GetGroup(ctx, r.GroupID)
	if err != nil {
		return err
	}
	if r.Active == 0 || r.DeletedAt.Valid || g.DeletedAt.Valid {
		return nil
	}
	table, err := fx.Load(ctx, q)
	if err != nil {
		return err
	}
	rule := toRecurring(r)
	occ := r.Occurrences
	for i := 0; i < maxCatchUp && Occurrence(r.StartDate, r.Cadence, occ) <= today; i++ {
		t := rule.Template
		t.ExpenseDate = Occurrence(r.StartDate, r.Cadence, occ)
		if t.OriginalCurrency != g.DefaultCurrency {
			if rate, ok := table.Rate(t.OriginalCurrency, g.DefaultCurrency); ok {
				t.FxRateMicros = rate
			}
		}
		rules, err := newExpenseRules(ctx, q, g)
		if err != nil {
			return err
		}
		rules.prevCategory = t.CategoryID
		if _, err := rules.validate(ctx, q, r.ID, t, true); err != nil {
			var ge *Error
			if !errors.As(err, &ge) {
				return err
			}
			return s.stopRule(ctx, q, r, occ, n)
		}
		id := newID()
		seq, err := s.insertExpenseWithRules(ctx, q, g, rules, id, t, r)
		if err != nil {
			return err
		}
		n.add(g.ID, seq)
		n.alert(push.ExpenseCreated, g.ID, id, "")
		occ++
	}
	if occ == r.Occurrences {
		return nil
	}
	now := s.nowMs()
	if err := q.UpdateRecurringRule(ctx, dbq.UpdateRecurringRuleParams{
		TemplateJson: r.TemplateJson, Cadence: r.Cadence, StartDate: r.StartDate, Occurrences: occ,
		NextRunDate: Occurrence(r.StartDate, r.Cadence, occ), Active: 1, UpdatedAt: now, ID: r.ID,
	}); err != nil {
		return err
	}
	seq, err := record(ctx, q, now, change{groupID: g.ID, entityType: EntityRecurring, entityID: r.ID, noAudit: true})
	if err != nil {
		return err
	}
	n.add(g.ID, seq)
	return nil
}

func (s *Service) insertExpenseWithRules(ctx context.Context, q *dbq.Queries, g dbq.Group, rules expenseRules, id string, t ExpenseTemplate, r dbq.RecurringRule) (int64, error) {
	c, err := rules.validate(ctx, q, id, t, true)
	if err != nil {
		return 0, err
	}
	return s.storeNewExpense(ctx, q, g, id, c, sql.NullString{}, optStr(r.ID), "")
}

func (s *Service) stopRule(ctx context.Context, q *dbq.Queries, r dbq.RecurringRule, occ int64, n *notifications) error {
	now := s.nowMs()
	if err := q.UpdateRecurringRule(ctx, dbq.UpdateRecurringRuleParams{
		TemplateJson: r.TemplateJson, Cadence: r.Cadence, StartDate: r.StartDate, Occurrences: occ,
		NextRunDate: Occurrence(r.StartDate, r.Cadence, occ), Active: 0, UpdatedAt: now, ID: r.ID,
	}); err != nil {
		return err
	}
	after, err := q.GetRecurringRule(ctx, r.ID)
	if err != nil {
		return err
	}
	seq, err := record(ctx, q, now, change{
		groupID: r.GroupID, entityType: EntityRecurring, entityID: r.ID, action: ActionUpdate,
		before: toRecurring(r), after: toRecurring(after),
	})
	if err != nil {
		return err
	}
	n.add(r.GroupID, seq)
	return nil
}
