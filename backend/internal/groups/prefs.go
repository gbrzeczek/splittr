package groups

import (
	"context"
	"database/sql"
	"errors"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// EntityPrefs is an account's private settings for one group. Its entity id
// is the group id; each account only ever reads and writes its own.
const EntityPrefs = "member_prefs"

// MemberPrefs is my private settings for a group (SPEC §1.4, §1.5): never
// shown to other members or guests, never audited, and synced only to my
// own devices (its sync_log rows carry my user id).
type MemberPrefs struct {
	GroupID                string  `json:"group_id"`
	PersonalBudgetMinor    *int64  `json:"personal_budget_minor"`
	PersonalBudgetCurrency *string `json:"personal_budget_currency"`
	PushMuted              bool    `json:"push_muted"`
	Version                int64   `json:"version"`
	UpdatedAt              int64   `json:"updated_at"`
}

func toPrefs(p dbq.MemberPref) MemberPrefs {
	return MemberPrefs{
		GroupID: p.GroupID, PersonalBudgetMinor: nullInt(p.PersonalBudgetMinor),
		PersonalBudgetCurrency: nullStr(p.PersonalBudgetCurrency), PushMuted: p.PushMuted != 0,
		Version: p.Version, UpdatedAt: p.UpdatedAt,
	}
}

// loadPrefs returns the account's settings for a group (defaults when unset).
func loadPrefs(ctx context.Context, q *dbq.Queries, userID, groupID string) (MemberPrefs, error) {
	p, err := q.GetMemberPrefs(ctx, dbq.GetMemberPrefsParams{UserID: userID, GroupID: groupID})
	if errors.Is(err, sql.ErrNoRows) {
		return MemberPrefs{GroupID: groupID}, nil
	}
	if err != nil {
		return MemberPrefs{}, err
	}
	return toPrefs(p), nil
}

// updatePrefs applies a partial patch to my settings for a group.
func (s *Service) updatePrefs(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	var p struct {
		PersonalBudget opt[*Budget] `json:"personal_budget"`
		PushMuted      opt[bool]    `json:"push_muted"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, nil, err
	}
	g, _, err := liveGroup(ctx, q, m.EntityID, user.ID)
	if err != nil {
		return 0, nil, err
	}
	if p.PersonalBudget.Set && p.PersonalBudget.Val != nil {
		if err := p.PersonalBudget.Val.validate(); err != nil {
			return 0, nil, err
		}
	}
	cur, err := q.GetMemberPrefs(ctx, dbq.GetMemberPrefsParams{UserID: user.ID, GroupID: g.ID})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, nil, err
	}
	next := cur
	if p.PersonalBudget.Set {
		next.PersonalBudgetMinor, next.PersonalBudgetCurrency = sql.NullInt64{}, sql.NullString{}
		if b := p.PersonalBudget.Val; b != nil {
			next.PersonalBudgetMinor = sql.NullInt64{Int64: b.AmountMinor, Valid: true}
			next.PersonalBudgetCurrency = sql.NullString{String: b.Currency, Valid: true}
		}
	}
	if p.PushMuted.Set {
		next.PushMuted = 0
		if p.PushMuted.Val {
			next.PushMuted = 1
		}
	}
	if err == nil && next == cur {
		return 0, nil, nil // nothing changed
	}
	now := s.nowMs()
	if err := q.UpsertMemberPrefs(ctx, dbq.UpsertMemberPrefsParams{
		UserID: user.ID, GroupID: g.ID, PersonalBudgetMinor: next.PersonalBudgetMinor,
		PersonalBudgetCurrency: next.PersonalBudgetCurrency, PushMuted: next.PushMuted, UpdatedAt: now,
	}); err != nil {
		return 0, nil, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityPrefs, entityID: g.ID, actor: user.ID,
		mutationID: m.MutationID, noAudit: true, private: user.ID,
	})
	if err != nil {
		return 0, nil, err
	}
	// Only my own devices hear about it.
	n.addPrivate(user.ID, g.ID, seq)
	return seq, nil, nil
}
