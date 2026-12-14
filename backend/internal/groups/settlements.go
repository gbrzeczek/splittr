package groups

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/ledger"
	"github.com/gbrzeczek/splittr/backend/internal/push"
)

const maxNoteLen = 200

// Settlement is a direct payment between two members. It was paid in
// OriginalCurrency and settles the balance in BaseCurrency, converted at
// FxRateMicros into the locked BaseAmountMinor. It never counts as spending.
type Settlement struct {
	ID                  string `json:"id"`
	GroupID             string `json:"group_id"`
	FromMemberID        string `json:"from_member_id"`
	ToMemberID          string `json:"to_member_id"`
	OriginalAmountMinor int64  `json:"original_amount_minor"`
	OriginalCurrency    string `json:"original_currency"`
	FxRateMicros        int64  `json:"fx_rate_micros"`
	BaseCurrency        string `json:"base_currency"`
	BaseAmountMinor     int64  `json:"base_amount_minor"`
	Note                string `json:"note"`
	SettledAt           string `json:"settled_at"`
	CreatedBy           string `json:"created_by,omitempty"`
	CreatedAt           int64  `json:"created_at"`
	Version             int64  `json:"version"`
	UpdatedAt           int64  `json:"updated_at"`
	DeletedAt           *int64 `json:"deleted_at"`
}

func toSettlement(s dbq.Settlement) Settlement {
	return Settlement{
		ID: s.ID, GroupID: s.GroupID, FromMemberID: s.FromMemberID, ToMemberID: s.ToMemberID,
		OriginalAmountMinor: s.OriginalAmountMinor, OriginalCurrency: s.OriginalCurrency, FxRateMicros: s.FxRateMicros,
		BaseCurrency: s.BaseCurrency, BaseAmountMinor: s.BaseAmountMinor, Note: s.Note, SettledAt: s.SettledAt,
		CreatedBy: s.CreatedBy, CreatedAt: s.CreatedAt, Version: s.Version, UpdatedAt: s.UpdatedAt, DeletedAt: nullInt(s.DeletedAt),
	}
}

type settlementFields struct {
	from, to, note, date string
	amount, rate         int64
	currency, base       string
	// baseAmount is computed by validate.
	baseAmount int64
}

func (f *settlementFields) validate(rules expenseRules) error {
	var err error
	if !rules.members[f.from] {
		return fieldErr("from_member_id", "invalid_member", "Choose who paid.")
	}
	if !rules.members[f.to] {
		return fieldErr("to_member_id", "invalid_member", "Choose who was paid.")
	}
	if f.from == f.to {
		return fieldErr("to_member_id", "same_member", "Choose two different people.")
	}
	if f.amount <= 0 || f.amount > ledger.MaxSafe {
		return fieldErr("original_amount_minor", "invalid", "Enter an amount above zero.")
	}
	f.currency = strings.ToUpper(strings.TrimSpace(f.currency))
	if !ledger.ValidCurrency(f.currency) {
		return fieldErr("original_currency", "invalid", "Choose a valid currency.")
	}
	f.base = strings.ToUpper(strings.TrimSpace(f.base))
	if !ledger.ValidCurrency(f.base) {
		return fieldErr("base_currency", "invalid", "Choose a valid currency.")
	}
	if f.currency == f.base {
		f.rate = ledger.RateScale
	} else if f.rate <= 0 || f.rate > ledger.MaxSafe {
		return fieldErr("fx_rate_micros", "invalid", "Enter an exchange rate above zero.")
	}
	if f.baseAmount, err = ledger.Convert(f.amount, f.currency, f.base, f.rate); err != nil || f.baseAmount <= 0 {
		return fieldErr("fx_rate_micros", "invalid", "This exchange rate is out of range.")
	}
	if !validDate(f.date) {
		return fieldErr("settled_at", "invalid", "Enter a date as YYYY-MM-DD.")
	}
	f.note, err = cleanText("note", f.note, maxNoteLen, false)
	return err
}

func (s *Service) createSettlement(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, error) {
	var p struct {
		GroupID             string `json:"group_id"`
		FromMemberID        string `json:"from_member_id"`
		ToMemberID          string `json:"to_member_id"`
		OriginalAmountMinor int64  `json:"original_amount_minor"`
		OriginalCurrency    string `json:"original_currency"`
		FxRateMicros        int64  `json:"fx_rate_micros"`
		BaseCurrency        string `json:"base_currency"`
		Note                string `json:"note"`
		SettledAt           string `json:"settled_at"`
		// Quiet skips Web Push alerts (bulk imports).
		Quiet bool `json:"quiet"`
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
	if _, err := q.GetSettlement(ctx, m.EntityID); err == nil {
		return 0, &Error{409, "exists", "This payment already exists.", ""}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	if p.BaseCurrency == "" {
		p.BaseCurrency = g.DefaultCurrency
	}
	if p.OriginalCurrency == "" {
		p.OriginalCurrency = p.BaseCurrency
	}
	rules, err := newExpenseRules(ctx, q, g)
	if err != nil {
		return 0, err
	}
	f := settlementFields{
		from: p.FromMemberID, to: p.ToMemberID, note: p.Note, date: p.SettledAt,
		amount: p.OriginalAmountMinor, currency: p.OriginalCurrency, rate: p.FxRateMicros, base: p.BaseCurrency,
	}
	if err := f.validate(rules); err != nil {
		return 0, err
	}
	now := s.nowMs()
	if err := q.CreateSettlement(ctx, dbq.CreateSettlementParams{
		ID: m.EntityID, GroupID: g.ID, FromMemberID: f.from, ToMemberID: f.to, OriginalAmountMinor: f.amount,
		OriginalCurrency: f.currency, FxRateMicros: f.rate, BaseCurrency: f.base, BaseAmountMinor: f.baseAmount,
		Note: f.note, SettledAt: f.date, CreatedBy: user.ID, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		return 0, err
	}
	after, err := q.GetSettlement(ctx, m.EntityID)
	if err != nil {
		return 0, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntitySettlement, entityID: after.ID, action: ActionCreate,
		actor: user.ID, after: toSettlement(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, err
	}
	n.add(g.ID, seq)
	if !p.Quiet {
		n.alert(push.SettlementCreated, g.ID, after.ID, user.ID)
	}
	return seq, nil
}

func settlementForWrite(ctx context.Context, q *dbq.Queries, user dbq.User, id string) (dbq.Settlement, dbq.Group, error) {
	st, err := q.GetSettlement(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return st, dbq.Group{}, errNotFound()
	}
	if err != nil {
		return st, dbq.Group{}, err
	}
	g, _, err := liveGroup(ctx, q, st.GroupID, user.ID)
	return st, g, err
}

func (s *Service) updateSettlement(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	var p struct {
		FromMemberID        opt[string] `json:"from_member_id"`
		ToMemberID          opt[string] `json:"to_member_id"`
		OriginalAmountMinor opt[int64]  `json:"original_amount_minor"`
		OriginalCurrency    opt[string] `json:"original_currency"`
		FxRateMicros        opt[int64]  `json:"fx_rate_micros"`
		BaseCurrency        opt[string] `json:"base_currency"`
		Note                opt[string] `json:"note"`
		SettledAt           opt[string] `json:"settled_at"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, nil, err
	}
	st, g, err := settlementForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	if st.DeletedAt.Valid {
		return 0, nil, &Error{409, "deleted", "This payment was deleted.", ""}
	}
	f := settlementFields{
		from: st.FromMemberID, to: st.ToMemberID, note: st.Note, date: st.SettledAt,
		amount: st.OriginalAmountMinor, currency: st.OriginalCurrency, rate: st.FxRateMicros, base: st.BaseCurrency,
	}
	setIf(&f.from, p.FromMemberID)
	setIf(&f.to, p.ToMemberID)
	setIf(&f.amount, p.OriginalAmountMinor)
	setIf(&f.currency, p.OriginalCurrency)
	setIf(&f.rate, p.FxRateMicros)
	setIf(&f.base, p.BaseCurrency)
	setIf(&f.note, p.Note)
	setIf(&f.date, p.SettledAt)
	rules, err := newExpenseRules(ctx, q, g)
	if err != nil {
		return 0, nil, err
	}
	if err := f.validate(rules); err != nil {
		return 0, nil, err
	}
	conflict, err := s.conflictWith(ctx, q, user, m, st.Version)
	if err != nil {
		return 0, nil, err
	}
	now := s.nowMs()
	if err := q.UpdateSettlement(ctx, dbq.UpdateSettlementParams{
		FromMemberID: f.from, ToMemberID: f.to, OriginalAmountMinor: f.amount, OriginalCurrency: f.currency,
		FxRateMicros: f.rate, BaseCurrency: f.base, BaseAmountMinor: f.baseAmount, Note: f.note, SettledAt: f.date, UpdatedAt: now, ID: st.ID,
	}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetSettlement(ctx, st.ID)
	if err != nil {
		return 0, nil, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntitySettlement, entityID: st.ID, action: ActionUpdate,
		actor: user.ID, before: toSettlement(st), after: toSettlement(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, conflict, nil
}

func (s *Service) deleteSettlement(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	if err := decodePayload(m.Payload, &struct{}{}); err != nil {
		return 0, nil, err
	}
	st, g, err := settlementForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	restore := m.Op == "restore"
	if st.DeletedAt.Valid != restore {
		return 0, nil, nil
	}
	now := s.nowMs()
	if err := q.SetSettlementDeleted(ctx, dbq.SetSettlementDeletedParams{DeletedAt: sql.NullInt64{Int64: now, Valid: !restore}, UpdatedAt: now, ID: st.ID}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetSettlement(ctx, st.ID)
	if err != nil {
		return 0, nil, err
	}
	action := ActionDelete
	if restore {
		action = ActionRestore
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntitySettlement, entityID: st.ID, action: action,
		actor: user.ID, before: toSettlement(st), after: toSettlement(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, nil, nil
}
