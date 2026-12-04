package groups

import (
	"context"
	"database/sql"
	"errors"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// maxPullChanges caps the entities returned by one delta pull; clients keep
// pulling while HasMore is set.
const maxPullChanges = 1000

// PullResult is a delta of everything the user can see since a sequence.
type PullResult struct {
	// Seq is the cursor for the next pull.
	Seq     int64 `json:"seq"`
	HasMore bool  `json:"has_more"`
	// GroupIDs lists every group the user currently belongs to. Clients drop
	// local data of any other group (the user left or was never a member).
	GroupIDs       []string        `json:"group_ids"`
	Groups         []Group         `json:"groups"`
	Members        []Member        `json:"members"`
	Expenses       []Expense       `json:"expenses"`
	Settlements    []Settlement    `json:"settlements"`
	Categories     []Category      `json:"categories"`
	RecurringRules []RecurringRule `json:"recurring_rules"`
	Attachments    []Attachment    `json:"attachments"`
	// MemberPrefs are my own private settings per group.
	MemberPrefs []MemberPrefs `json:"member_prefs"`
	// FX is the cached exchange-rate table, set by the API layer when the
	// client's copy is older (see fx.Table).
	FX any `json:"fx,omitempty"`
}

// Pull returns changes after since. Groups the user (re)joined after since,
// or all groups when since is 0, come as full snapshots.
func (s *Service) Pull(ctx context.Context, userID string, since int64) (PullResult, error) {
	q := s.q
	// Read the cursor first: SQLite commits writers one at a time in seq
	// order, so every change up to upto is visible to the reads below.
	upto, err := q.MaxSyncSeq(ctx)
	if err != nil {
		return PullResult{}, err
	}
	if since < 0 || since > upto {
		since = 0 // unknown cursor (e.g. restored database): start over
	}
	groups, err := q.ListGroupsForUser(ctx, optStr(userID))
	if err != nil {
		return PullResult{}, err
	}
	out := PullResult{
		Seq: upto, GroupIDs: []string{}, Groups: []Group{}, Members: []Member{},
		Expenses: []Expense{}, Settlements: []Settlement{}, Categories: []Category{},
		RecurringRules: []RecurringRule{}, Attachments: []Attachment{}, MemberPrefs: []MemberPrefs{},
	}
	pay := paymentCache{}
	var delta []string
	for _, g := range groups {
		out.GroupIDs = append(out.GroupIDs, g.ID)
		full := since == 0
		if !full {
			me, err := q.GetMembershipByUser(ctx, dbq.GetMembershipByUserParams{GroupID: g.ID, UserID: optStr(userID)})
			if err != nil {
				return PullResult{}, err
			}
			joined, err := q.LastMembershipSeq(ctx, me.ID)
			if err != nil {
				return PullResult{}, err
			}
			full = joined > since
		}
		if !full {
			delta = append(delta, g.ID)
			continue
		}
		out.Groups = append(out.Groups, toGroup(g))
		members, err := q.ListMembers(ctx, g.ID)
		if err != nil {
			return PullResult{}, err
		}
		for _, m := range members {
			mm := toMember(m, userID)
			if err := pay.fill(ctx, q, &mm); err != nil {
				return PullResult{}, err
			}
			out.Members = append(out.Members, mm)
		}
		if err := s.fullGroupData(ctx, q, g.ID, &out); err != nil {
			return PullResult{}, err
		}
		if p, err := q.GetMemberPrefs(ctx, dbq.GetMemberPrefsParams{UserID: userID, GroupID: g.ID}); err == nil {
			out.MemberPrefs = append(out.MemberPrefs, toPrefs(p))
		} else if !errors.Is(err, sql.ErrNoRows) {
			return PullResult{}, err
		}
	}
	if len(delta) == 0 {
		return out, nil
	}
	changes, err := q.ListChangesSince(ctx, dbq.ListChangesSinceParams{Seq: since, Seq_2: upto, UserID: optStr(userID), GroupIds: delta, Limit: maxPullChanges})
	if err != nil {
		return PullResult{}, err
	}
	if len(changes) == maxPullChanges {
		out.HasMore = true
		out.Seq = changes[len(changes)-1].Seq
	}
	for _, c := range changes {
		switch c.EntityType {
		case EntityGroup:
			g, err := q.GetGroup(ctx, c.EntityID)
			if err != nil {
				return PullResult{}, err
			}
			out.Groups = append(out.Groups, toGroup(g))
		case EntityMember:
			m, err := q.GetMember(ctx, c.EntityID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return PullResult{}, err
			}
			mm := toMember(m, userID)
			if err := pay.fill(ctx, q, &mm); err != nil {
				return PullResult{}, err
			}
			out.Members = append(out.Members, mm)
		case EntityExpense:
			e, err := loadExpense(ctx, q, c.EntityID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return PullResult{}, err
			}
			out.Expenses = append(out.Expenses, e)
		case EntitySettlement:
			st, err := q.GetSettlement(ctx, c.EntityID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return PullResult{}, err
			}
			out.Settlements = append(out.Settlements, toSettlement(st))
		case EntityCategory:
			cat, err := q.GetCategory(ctx, c.EntityID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return PullResult{}, err
			}
			out.Categories = append(out.Categories, toCategory(cat))
		case EntityRecurring:
			r, err := q.GetRecurringRule(ctx, c.EntityID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return PullResult{}, err
			}
			out.RecurringRules = append(out.RecurringRules, toRecurring(r))
		case EntityPrefs:
			// Listed only for its own account (sync_log.user_id).
			p, err := loadPrefs(ctx, q, userID, c.GroupID)
			if err != nil {
				return PullResult{}, err
			}
			out.MemberPrefs = append(out.MemberPrefs, p)
		case EntityAttachment:
			a, err := q.GetAttachment(ctx, c.EntityID)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return PullResult{}, err
			}
			out.Attachments = append(out.Attachments, toAttachment(a))
		}
	}
	return out, nil
}

// fullGroupData appends every expense, settlement, custom category,
// recurring rule and attachment of a group (soft-deleted ones included).
func (s *Service) fullGroupData(ctx context.Context, q *dbq.Queries, groupID string, out *PullResult) error {
	expenses, err := loadGroupExpenses(ctx, q, groupID)
	if err != nil {
		return err
	}
	out.Expenses = append(out.Expenses, expenses...)
	sts, err := q.ListGroupSettlements(ctx, groupID)
	if err != nil {
		return err
	}
	for _, st := range sts {
		out.Settlements = append(out.Settlements, toSettlement(st))
	}
	cats, err := q.ListGroupCategories(ctx, optStr(groupID))
	if err != nil {
		return err
	}
	for _, c := range cats {
		out.Categories = append(out.Categories, toCategory(c))
	}
	rules, err := q.ListGroupRecurringRules(ctx, groupID)
	if err != nil {
		return err
	}
	for _, r := range rules {
		out.RecurringRules = append(out.RecurringRules, toRecurring(r))
	}
	atts, err := q.ListGroupAttachments(ctx, groupID)
	if err != nil {
		return err
	}
	for _, a := range atts {
		out.Attachments = append(out.Attachments, toAttachment(a))
	}
	return nil
}
