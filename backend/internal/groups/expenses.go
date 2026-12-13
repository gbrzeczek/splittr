package groups

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/ledger"
	"github.com/gbrzeczek/splittr/backend/internal/push"
)

// Limits on expense input.
const (
	maxTitleLen    = 120
	maxNotesLen    = 1000
	maxSplitSize   = 200
	maxItems       = 200
	maxItemNameLen = 80
	maxItemIDLen   = 64
)

// Receipt item types. Items are split by member quantities; tax, tip and
// discount form the net adjustment distributed by item subtotal.
const (
	ItemItem     = "item"
	ItemTax      = "tax"
	ItemTip      = "tip"
	ItemDiscount = "discount"
)

// SplitEntry is one member's line in a payer or participant split: the
// input (by mode) and the resulting amount in the base currency.
type SplitEntry struct {
	MemberID    string `json:"member_id"`
	Input       int64  `json:"input"`
	AmountMinor int64  `json:"amount_minor"`
}

// ExpenseItem is one receipt line of an itemized expense (original currency).
type ExpenseItem struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	AmountMinor int64          `json:"amount_minor"`
	ItemType    string         `json:"item_type"`
	Members     []ledger.Entry `json:"members"`
}

// Expense is an expense as members see it (and its audit snapshot).
type Expense struct {
	ID                  string        `json:"id"`
	GroupID             string        `json:"group_id"`
	Title               string        `json:"title"`
	Notes               string        `json:"notes"`
	CategoryID          *string       `json:"category_id"`
	ExpenseDate         string        `json:"expense_date"`
	OriginalAmountMinor int64         `json:"original_amount_minor"`
	OriginalCurrency    string        `json:"original_currency"`
	FxRateMicros        int64         `json:"fx_rate_micros"`
	BaseCurrency        string        `json:"base_currency"`
	BaseAmountMinor     int64         `json:"base_amount_minor"`
	PayerSplitMode      string        `json:"payer_split_mode"`
	ExpenseSplitMode    string        `json:"expense_split_mode"`
	Payers              []SplitEntry  `json:"payers"`
	Shares              []SplitEntry  `json:"shares"`
	Items               []ExpenseItem `json:"items"`
	RecurringRuleID     *string       `json:"recurring_rule_id"`
	CreatedBy           *string       `json:"created_by"`
	CreatedAt           int64         `json:"created_at"`
	Version             int64         `json:"version"`
	UpdatedAt           int64         `json:"updated_at"`
	DeletedAt           *int64        `json:"deleted_at"`
}

func toExpense(e dbq.Expense, payers []dbq.ExpensePayer, shares []dbq.ExpenseShare, items []dbq.ExpenseReceiptItem) Expense {
	out := Expense{
		ID: e.ID, GroupID: e.GroupID, Title: e.Title, Notes: e.Notes, CategoryID: nullStr(e.CategoryID),
		ExpenseDate: e.ExpenseDate, OriginalAmountMinor: e.OriginalAmountMinor, OriginalCurrency: e.OriginalCurrency,
		FxRateMicros: e.FxRateMicros, BaseCurrency: e.BaseCurrency, BaseAmountMinor: e.BaseAmountMinor,
		PayerSplitMode: e.PayerSplitMode, ExpenseSplitMode: e.ExpenseSplitMode,
		Payers: []SplitEntry{}, Shares: []SplitEntry{}, Items: []ExpenseItem{},
		RecurringRuleID: nullStr(e.RecurringRuleID), CreatedBy: nullStr(e.CreatedBy), CreatedAt: e.CreatedAt,
		Version: e.Version, UpdatedAt: e.UpdatedAt, DeletedAt: nullInt(e.DeletedAt),
	}
	for _, p := range payers {
		out.Payers = append(out.Payers, SplitEntry{p.MemberID, p.InputValue, p.AmountMinor})
	}
	for _, s := range shares {
		out.Shares = append(out.Shares, SplitEntry{s.MemberID, s.InputValue, s.AmountMinor})
	}
	for _, it := range items {
		members := []ledger.Entry{}
		_ = json.Unmarshal([]byte(it.MemberWeightsJson), &members)
		out.Items = append(out.Items, ExpenseItem{ID: it.ID, Name: it.Name, AmountMinor: it.AmountMinor, ItemType: it.ItemType, Members: members})
	}
	return out
}

func loadExpense(ctx context.Context, q *dbq.Queries, id string) (Expense, error) {
	e, err := q.GetExpense(ctx, id)
	if err != nil {
		return Expense{}, err
	}
	payers, err := q.ListExpensePayers(ctx, id)
	if err != nil {
		return Expense{}, err
	}
	shares, err := q.ListExpenseShares(ctx, id)
	if err != nil {
		return Expense{}, err
	}
	items, err := q.ListExpenseItems(ctx, id)
	if err != nil {
		return Expense{}, err
	}
	return toExpense(e, payers, shares, items), nil
}

// loadGroupExpenses loads every expense of a group (deleted ones included).
func loadGroupExpenses(ctx context.Context, q *dbq.Queries, groupID string) ([]Expense, error) {
	rows, err := q.ListGroupExpenses(ctx, groupID)
	if err != nil {
		return nil, err
	}
	payers, err := q.ListGroupPayers(ctx, groupID)
	if err != nil {
		return nil, err
	}
	shares, err := q.ListGroupShares(ctx, groupID)
	if err != nil {
		return nil, err
	}
	items, err := q.ListGroupItems(ctx, groupID)
	if err != nil {
		return nil, err
	}
	pm := map[string][]dbq.ExpensePayer{}
	for _, p := range payers {
		pm[p.ExpenseID] = append(pm[p.ExpenseID], p)
	}
	sm := map[string][]dbq.ExpenseShare{}
	for _, s := range shares {
		sm[s.ExpenseID] = append(sm[s.ExpenseID], s)
	}
	im := map[string][]dbq.ExpenseReceiptItem{}
	for _, it := range items {
		im[it.ExpenseID] = append(im[it.ExpenseID], it)
	}
	out := make([]Expense, 0, len(rows))
	for _, e := range rows {
		out = append(out, toExpense(e, pm[e.ID], sm[e.ID], im[e.ID]))
	}
	return out, nil
}

// ExpenseTemplate holds the user-editable fields of an expense. It is the
// create payload (plus group_id/base_currency) and a recurring rule's
// template.
type ExpenseTemplate struct {
	Title               string         `json:"title"`
	Notes               string         `json:"notes"`
	CategoryID          *string        `json:"category_id"`
	ExpenseDate         string         `json:"expense_date,omitempty"`
	OriginalAmountMinor int64          `json:"original_amount_minor"`
	OriginalCurrency    string         `json:"original_currency"`
	FxRateMicros        int64          `json:"fx_rate_micros"`
	PayerSplitMode      string         `json:"payer_split_mode"`
	Payers              []ledger.Entry `json:"payers"`
	ExpenseSplitMode    string         `json:"expense_split_mode"`
	Shares              []ledger.Entry `json:"shares"`
	Items               []ExpenseItem  `json:"items"`
}

func templateOf(e Expense) ExpenseTemplate {
	t := ExpenseTemplate{
		Title: e.Title, Notes: e.Notes, CategoryID: e.CategoryID, ExpenseDate: e.ExpenseDate,
		OriginalAmountMinor: e.OriginalAmountMinor, OriginalCurrency: e.OriginalCurrency, FxRateMicros: e.FxRateMicros,
		PayerSplitMode: e.PayerSplitMode, ExpenseSplitMode: e.ExpenseSplitMode, Items: e.Items,
		Payers: []ledger.Entry{}, Shares: []ledger.Entry{},
	}
	for _, p := range e.Payers {
		t.Payers = append(t.Payers, ledger.Entry{MemberID: p.MemberID, Input: p.Input})
	}
	for _, s := range e.Shares {
		t.Shares = append(t.Shares, ledger.Entry{MemberID: s.MemberID, Input: s.Input})
	}
	return t
}

// computed is a validated expense with its ledger effect.
type computed struct {
	t      ExpenseTemplate
	base   string
	result ledger.ExpenseResult
}

func cleanText(field, s string, max int, required bool) (string, error) {
	s = strings.Join(strings.Fields(s), " ")
	if required && s == "" {
		return "", fieldErr(field, "required", "Enter a title.")
	}
	if utf8.RuneCountInString(s) > max {
		return "", fieldErr(field, "too_long", "This is too long.")
	}
	return s, nil
}

func validMode(m string, items bool) bool {
	switch ledger.Mode(m) {
	case ledger.ModeEven, ledger.ModeExact, ledger.ModePercent, ledger.ModeShares:
		return true
	case ledger.ModeItems:
		return items
	}
	return false
}

// splitErr maps a ledger error to a field error on field.
func splitErr(field string, err error) error {
	switch ledger.Code(err) {
	case "exact_mismatch":
		return fieldErr(field, "exact_mismatch", "The amounts must add up to the total.")
	case "percent_mismatch":
		return fieldErr(field, "percent_mismatch", "The percentages must add up to 100%.")
	case "no_participants":
		return fieldErr(field, "no_participants", "Choose at least one person.")
	case "":
		return err
	}
	return fieldErr(field, "invalid", "Check the amounts.")
}

// expenseRules is the group context an expense is validated against.
type expenseRules struct {
	group dbq.Group
	// base is the currency the expense is counted in: the group's currency
	// for new expenses, and the expense's own one once stored.
	base string
	// members that may appear in splits (not removed).
	members map[string]bool
	// previous category id: a deleted custom category stays allowed on an
	// expense that already had it.
	prevCategory *string
}

func newExpenseRules(ctx context.Context, q *dbq.Queries, g dbq.Group) (expenseRules, error) {
	r := expenseRules{group: g, base: g.DefaultCurrency, members: map[string]bool{}}
	ms, err := q.ListMembers(ctx, g.ID)
	if err != nil {
		return r, err
	}
	for _, m := range ms {
		if !m.DeletedAt.Valid {
			r.members[m.ID] = true
		}
	}
	return r, nil
}

func (r expenseRules) checkEntries(field string, es []ledger.Entry, mode string) ([]ledger.Entry, error) {
	if len(es) > maxSplitSize {
		return nil, fieldErr(field, "too_many", "Too many people.")
	}
	out := make([]ledger.Entry, len(es))
	for i, e := range es {
		if !r.members[e.MemberID] {
			return nil, fieldErr(field, "invalid_member", "Everyone in a split must be a member of the group.")
		}
		if mode == string(ledger.ModeEven) {
			e.Input = 0 // inputs are ignored for even splits
		}
		out[i] = e
	}
	return out, nil
}

// validate normalizes and checks t (with a dummy-safe id for the seeds) and
// computes its ledger effect in the group's currency.
func (r expenseRules) validate(ctx context.Context, q *dbq.Queries, id string, t ExpenseTemplate, needDate bool) (computed, error) {
	var err error
	if t.Title, err = cleanText("title", t.Title, maxTitleLen, true); err != nil {
		return computed{}, err
	}
	if t.Notes, err = cleanText("notes", t.Notes, maxNotesLen, false); err != nil {
		return computed{}, err
	}
	if needDate && !validDate(t.ExpenseDate) {
		return computed{}, fieldErr("expense_date", "invalid", "Enter a date as YYYY-MM-DD.")
	}
	if t.CategoryID != nil {
		c, err := q.GetCategory(ctx, *t.CategoryID)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && c.GroupID.Valid && c.GroupID.String != r.group.ID) {
			return computed{}, fieldErr("category_id", "invalid", "Choose a category of this group.")
		}
		if err != nil {
			return computed{}, err
		}
		unchanged := r.prevCategory != nil && *r.prevCategory == c.ID
		if c.DeletedAt.Valid && !unchanged {
			return computed{}, fieldErr("category_id", "deleted", "This category was deleted.")
		}
		if c.ParentID.Valid && !unchanged {
			p, err := q.GetCategory(ctx, c.ParentID.String)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return computed{}, err
			}
			if err == nil && p.DeletedAt.Valid {
				return computed{}, fieldErr("category_id", "deleted", "This category was deleted.")
			}
		}
	}
	if t.OriginalAmountMinor <= 0 || t.OriginalAmountMinor > ledger.MaxSafe {
		return computed{}, fieldErr("original_amount_minor", "invalid", "Enter an amount above zero.")
	}
	t.OriginalCurrency = strings.ToUpper(strings.TrimSpace(t.OriginalCurrency))
	if !ledger.ValidCurrency(t.OriginalCurrency) {
		return computed{}, fieldErr("original_currency", "invalid", "Choose a valid currency.")
	}
	base := r.base
	if t.OriginalCurrency == base {
		t.FxRateMicros = ledger.RateScale
	} else if t.FxRateMicros <= 0 || t.FxRateMicros > ledger.MaxSafe {
		return computed{}, fieldErr("fx_rate_micros", "invalid", "Enter an exchange rate above zero.")
	}
	if !validMode(t.PayerSplitMode, false) {
		return computed{}, fieldErr("payer_split_mode", "invalid", "Choose how the payment is split.")
	}
	if !validMode(t.ExpenseSplitMode, true) {
		return computed{}, fieldErr("expense_split_mode", "invalid", "Choose how the expense is split.")
	}
	if t.Payers, err = r.checkEntries("payers", t.Payers, t.PayerSplitMode); err != nil {
		return computed{}, err
	}
	in := ledger.ExpenseInput{
		ID: id, OriginalAmount: t.OriginalAmountMinor, OriginalCurrency: t.OriginalCurrency,
		BaseCurrency: base, FxRateMicros: t.FxRateMicros,
		PayerMode: ledger.Mode(t.PayerSplitMode), Payers: t.Payers, ShareMode: ledger.Mode(t.ExpenseSplitMode),
	}
	if t.ExpenseSplitMode == string(ledger.ModeItems) {
		t.Shares = []ledger.Entry{}
		if in.Items, in.Adjustment, err = r.checkItems(t.Items); err != nil {
			return computed{}, err
		}
	} else {
		t.Items = []ExpenseItem{}
		if t.Shares, err = r.checkEntries("shares", t.Shares, t.ExpenseSplitMode); err != nil {
			return computed{}, err
		}
		in.Shares = t.Shares
	}
	if t.Items == nil {
		t.Items = []ExpenseItem{}
	}
	// Attribute split errors to the right side before computing the whole.
	if _, err := ledger.Split(t.OriginalAmountMinor, in.PayerMode, in.Payers, id+":payers"); err != nil {
		return computed{}, splitErr("payers", err)
	}
	if _, err := ledger.Convert(t.OriginalAmountMinor, t.OriginalCurrency, base, t.FxRateMicros); err != nil {
		return computed{}, fieldErr("fx_rate_micros", "invalid", "This exchange rate is out of range.")
	}
	res, err := ledger.ComputeExpense(in)
	if err != nil {
		field := "shares"
		if in.ShareMode == ledger.ModeItems {
			field = "items"
		}
		return computed{}, splitErr(field, err)
	}
	return computed{t: t, base: base, result: res}, nil
}

func (r expenseRules) checkItems(items []ExpenseItem) ([]ledger.Item, int64, error) {
	if len(items) == 0 || len(items) > maxItems {
		return nil, 0, fieldErr("items", "invalid", "Add the receipt's items.")
	}
	var out []ledger.Item
	var adj int64
	seen := map[string]bool{}
	for i := range items {
		it := &items[i]
		if it.ID == "" || len(it.ID) > maxItemIDLen || seen[it.ID] {
			return nil, 0, fieldErr("items", "invalid", "Each item needs a unique id.")
		}
		seen[it.ID] = true
		name, err := cleanText("items", it.Name, maxItemNameLen, false)
		if err != nil {
			return nil, 0, err
		}
		it.Name = name
		if it.AmountMinor < 0 || it.AmountMinor > ledger.MaxSafe {
			return nil, 0, fieldErr("items", "invalid", "Item amounts can't be negative.")
		}
		switch it.ItemType {
		case ItemItem:
			if it.Members == nil {
				it.Members = []ledger.Entry{}
			}
			for _, m := range it.Members {
				if !r.members[m.MemberID] {
					return nil, 0, fieldErr("items", "invalid_member", "Everyone in a split must be a member of the group.")
				}
			}
			out = append(out, ledger.Item{ID: it.ID, Amount: it.AmountMinor, Members: it.Members})
		case ItemTax, ItemTip, ItemDiscount:
			it.Members = []ledger.Entry{}
			if it.ItemType == ItemDiscount {
				adj -= it.AmountMinor
			} else {
				adj += it.AmountMinor
			}
		default:
			return nil, 0, fieldErr("items", "invalid", "Unknown item type.")
		}
	}
	if len(out) == 0 {
		return nil, 0, fieldErr("items", "no_participants", "Add at least one item.")
	}
	return out, adj, nil
}

// storeSplits (re)writes an expense's payers, shares and items.
func storeSplits(ctx context.Context, q *dbq.Queries, id string, c computed) error {
	for _, del := range []func(context.Context, string) error{q.DeleteExpensePayers, q.DeleteExpenseShares, q.DeleteExpenseItems} {
		if err := del(ctx, id); err != nil {
			return err
		}
	}
	inputs := func(es []ledger.Entry) map[string]int64 {
		m := map[string]int64{}
		for _, e := range es {
			m[e.MemberID] = e.Input
		}
		return m
	}
	pin := inputs(c.t.Payers)
	for i, p := range c.result.Payers {
		if err := q.InsertExpensePayer(ctx, dbq.InsertExpensePayerParams{ExpenseID: id, MemberID: p.MemberID, Position: int64(i), InputValue: pin[p.MemberID], AmountMinor: p.Amount}); err != nil {
			return err
		}
	}
	sin := inputs(c.t.Shares)
	for i, s := range c.result.Shares {
		if err := q.InsertExpenseShare(ctx, dbq.InsertExpenseShareParams{ExpenseID: id, MemberID: s.MemberID, Position: int64(i), InputValue: sin[s.MemberID], AmountMinor: s.Amount}); err != nil {
			return err
		}
	}
	for i, it := range c.t.Items {
		w, _ := json.Marshal(it.Members)
		if err := q.InsertExpenseItem(ctx, dbq.InsertExpenseItemParams{ID: it.ID, ExpenseID: id, Position: int64(i), Name: it.Name, AmountMinor: it.AmountMinor, ItemType: it.ItemType, MemberWeightsJson: string(w)}); err != nil {
			return err
		}
	}
	return nil
}

// liveGroup loads a group for writing: the caller must be an active member
// and the group not deleted.
func liveGroup(ctx context.Context, q *dbq.Queries, groupID, userID string) (dbq.Group, dbq.GroupMember, error) {
	g, me, err := activeMembership(ctx, q, groupID, userID)
	if err != nil {
		return g, me, err
	}
	if g.DeletedAt.Valid {
		return g, me, &Error{409, "deleted", "This group was deleted.", ""}
	}
	return g, me, nil
}

func (s *Service) createExpense(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, error) {
	var p struct {
		ExpenseTemplate
		GroupID      string `json:"group_id"`
		BaseCurrency string `json:"base_currency"`
		// Quiet skips Web Push alerts (bulk imports); the change still
		// syncs and is audited like any other.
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
	if exists, err := q.ExpenseExists(ctx, m.EntityID); err != nil || exists {
		if err != nil {
			return 0, err
		}
		return 0, &Error{409, "exists", "This expense already exists.", ""}
	}
	// The client computed the split in the currency it saw as the group's;
	// keep it even if the group's currency changed meanwhile.
	base := strings.ToUpper(strings.TrimSpace(p.BaseCurrency))
	if base == "" {
		base = g.DefaultCurrency
	}
	if !ledger.ValidCurrency(base) {
		return 0, fieldErr("base_currency", "invalid", "Choose a valid currency.")
	}
	seq, err := s.insertExpense(ctx, q, g, base, m.EntityID, p.ExpenseTemplate, optStr(user.ID), sql.NullString{}, m.MutationID)
	if err != nil {
		return 0, err
	}
	n.add(g.ID, seq)
	if !p.Quiet {
		n.alert(push.ExpenseCreated, g.ID, m.EntityID, user.ID)
	}
	return seq, nil
}

// insertExpense validates and stores a new expense and journals it.
func (s *Service) insertExpense(ctx context.Context, q *dbq.Queries, g dbq.Group, base, id string, t ExpenseTemplate, createdBy, ruleID sql.NullString, mutationID string) (int64, error) {
	rules, err := newExpenseRules(ctx, q, g)
	if err != nil {
		return 0, err
	}
	rules.base = base
	c, err := rules.validate(ctx, q, id, t, true)
	if err != nil {
		return 0, err
	}
	return s.storeNewExpense(ctx, q, g, id, c, createdBy, ruleID, mutationID)
}

// storeNewExpense stores a validated expense and journals its creation.
func (s *Service) storeNewExpense(ctx context.Context, q *dbq.Queries, g dbq.Group, id string, c computed, createdBy, ruleID sql.NullString, mutationID string) (int64, error) {
	now := s.nowMs()
	if err := q.CreateExpense(ctx, dbq.CreateExpenseParams{
		ID: id, GroupID: g.ID, Title: c.t.Title, Notes: c.t.Notes, CategoryID: ns(c.t.CategoryID),
		ExpenseDate: c.t.ExpenseDate, OriginalAmountMinor: c.t.OriginalAmountMinor, OriginalCurrency: c.t.OriginalCurrency,
		FxRateMicros: c.t.FxRateMicros, BaseCurrency: c.base, BaseAmountMinor: c.result.BaseAmount,
		PayerSplitMode: c.t.PayerSplitMode, ExpenseSplitMode: c.t.ExpenseSplitMode, RecurringRuleID: ruleID,
		CreatedBy: createdBy, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		return 0, err
	}
	if err := storeSplits(ctx, q, id, c); err != nil {
		return 0, err
	}
	after, err := loadExpense(ctx, q, id)
	if err != nil {
		return 0, err
	}
	return record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityExpense, entityID: id, action: ActionCreate,
		actor: createdBy.String, after: after, mutationID: mutationID,
	})
}

// expenseForWrite loads an expense whose live group the caller belongs to.
func expenseForWrite(ctx context.Context, q *dbq.Queries, user dbq.User, id string) (Expense, dbq.Group, error) {
	e, err := loadExpense(ctx, q, id)
	if errors.Is(err, sql.ErrNoRows) {
		return e, dbq.Group{}, errNotFound()
	}
	if err != nil {
		return e, dbq.Group{}, err
	}
	g, _, err := liveGroup(ctx, q, e.GroupID, user.ID)
	return e, g, err
}

func (s *Service) updateExpense(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	var p struct {
		Title               opt[string]         `json:"title"`
		Notes               opt[string]         `json:"notes"`
		CategoryID          opt[*string]        `json:"category_id"`
		ExpenseDate         opt[string]         `json:"expense_date"`
		OriginalAmountMinor opt[int64]          `json:"original_amount_minor"`
		OriginalCurrency    opt[string]         `json:"original_currency"`
		FxRateMicros        opt[int64]          `json:"fx_rate_micros"`
		PayerSplitMode      opt[string]         `json:"payer_split_mode"`
		Payers              opt[[]ledger.Entry] `json:"payers"`
		ExpenseSplitMode    opt[string]         `json:"expense_split_mode"`
		Shares              opt[[]ledger.Entry] `json:"shares"`
		Items               opt[[]ExpenseItem]  `json:"items"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, nil, err
	}
	before, g, err := expenseForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	if before.DeletedAt != nil {
		return 0, nil, &Error{409, "deleted", "This expense was deleted.", ""}
	}
	t := templateOf(before)
	setIf(&t.Title, p.Title)
	setIf(&t.Notes, p.Notes)
	setIf(&t.CategoryID, p.CategoryID)
	setIf(&t.ExpenseDate, p.ExpenseDate)
	setIf(&t.OriginalAmountMinor, p.OriginalAmountMinor)
	setIf(&t.OriginalCurrency, p.OriginalCurrency)
	setIf(&t.FxRateMicros, p.FxRateMicros)
	setIf(&t.PayerSplitMode, p.PayerSplitMode)
	setIf(&t.Payers, p.Payers)
	setIf(&t.ExpenseSplitMode, p.ExpenseSplitMode)
	setIf(&t.Shares, p.Shares)
	setIf(&t.Items, p.Items)
	rules, err := newExpenseRules(ctx, q, g)
	if err != nil {
		return 0, nil, err
	}
	rules.prevCategory = before.CategoryID
	rules.base = before.BaseCurrency
	c, err := rules.validate(ctx, q, before.ID, t, true)
	if err != nil {
		return 0, nil, err
	}
	conflict, err := s.conflictWith(ctx, q, user, m, before.Version)
	if err != nil {
		return 0, nil, err
	}
	now := s.nowMs()
	if err := q.UpdateExpense(ctx, dbq.UpdateExpenseParams{
		Title: c.t.Title, Notes: c.t.Notes, CategoryID: ns(c.t.CategoryID), ExpenseDate: c.t.ExpenseDate,
		OriginalAmountMinor: c.t.OriginalAmountMinor, OriginalCurrency: c.t.OriginalCurrency, FxRateMicros: c.t.FxRateMicros,
		BaseCurrency: c.base, BaseAmountMinor: c.result.BaseAmount, PayerSplitMode: c.t.PayerSplitMode,
		ExpenseSplitMode: c.t.ExpenseSplitMode, UpdatedAt: now, ID: before.ID,
	}); err != nil {
		return 0, nil, err
	}
	if err := storeSplits(ctx, q, before.ID, c); err != nil {
		return 0, nil, err
	}
	after, err := loadExpense(ctx, q, before.ID)
	if err != nil {
		return 0, nil, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityExpense, entityID: before.ID, action: ActionUpdate,
		actor: user.ID, before: before, after: after, mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	n.alert(push.ExpenseUpdated, g.ID, before.ID, user.ID)
	return seq, conflict, nil
}

func setIf[T any](dst *T, o opt[T]) {
	if o.Set {
		*dst = o.Val
	}
}

// deleteExpense soft-deletes (op delete) or restores (op restore) an expense.
func (s *Service) deleteExpense(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	if err := decodePayload(m.Payload, &struct{}{}); err != nil {
		return 0, nil, err
	}
	before, g, err := expenseForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	restore := m.Op == "restore"
	if (before.DeletedAt != nil) != restore {
		return 0, nil, nil // already in the requested state
	}
	now := s.nowMs()
	if err := q.SetExpenseDeleted(ctx, dbq.SetExpenseDeletedParams{DeletedAt: sql.NullInt64{Int64: now, Valid: !restore}, UpdatedAt: now, ID: before.ID}); err != nil {
		return 0, nil, err
	}
	after, err := loadExpense(ctx, q, before.ID)
	if err != nil {
		return 0, nil, err
	}
	action := ActionDelete
	if restore {
		action = ActionRestore
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityExpense, entityID: before.ID, action: action,
		actor: user.ID, before: before, after: after, mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, nil, nil
}
