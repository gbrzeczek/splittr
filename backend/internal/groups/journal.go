package groups

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/push"
)

// Entity types in the journal and the sync protocol.
const (
	EntityGroup      = "group"
	EntityMember     = "group_member"
	EntityInvite     = "group_invite"
	EntityExpense    = "expense"
	EntitySettlement = "settlement"
	EntityCategory   = "category"
	EntityRecurring  = "recurring_rule"
	EntityAttachment = "attachment"
)

// Audit actions.
const (
	ActionCreate  = "create"
	ActionUpdate  = "update"
	ActionDelete  = "delete"
	ActionRestore = "restore"
)

// change is one journal entry: an immutable audit event with full
// before/after snapshots, plus a sync_log row clients pull from.
type change struct {
	groupID    string
	entityType string
	entityID   string
	action     string
	actor      string // user id; "" for system changes
	before     any    // nil for creates
	after      any
	mutationID string // idempotency key of the client mutation, if any
	// noSync records only the audit event (entities clients do not sync,
	// e.g. invites).
	noSync bool
	// noAudit records only the sync entry: changes that are not group
	// edits (a recurring rule advancing, a member's profile payment details).
	noAudit bool
	// private makes the change visible to this account only (sync_log
	// user_id): other members' pulls skip it.
	private string
}

func snapshot(v any) sql.NullString {
	if v == nil {
		return sql.NullString{}
	}
	b, err := json.Marshal(v)
	if err != nil {
		panic(err) // snapshots are plain structs
	}
	return sql.NullString{String: string(b), Valid: true}
}

func optStr(s string) sql.NullString { return sql.NullString{String: s, Valid: s != ""} }

// record writes a change inside the caller's transaction and returns its
// sync sequence number (0 when noSync).
func record(ctx context.Context, q *dbq.Queries, now int64, c change) (int64, error) {
	if c.noAudit {
		return q.InsertSyncLog(ctx, dbq.InsertSyncLogParams{
			GroupID: c.groupID, EntityType: c.entityType, EntityID: c.entityID,
			MutationID: optStr(c.mutationID), ActorUserID: optStr(c.actor), CreatedAt: now,
			UserID: optStr(c.private),
		})
	}
	if err := q.InsertAuditEvent(ctx, dbq.InsertAuditEventParams{
		GroupID: c.groupID, EntityType: c.entityType, EntityID: c.entityID, Action: c.action,
		ActorUserID: optStr(c.actor), BeforeJson: snapshot(c.before), AfterJson: snapshot(c.after),
		CreatedAt: now,
	}); err != nil {
		return 0, err
	}
	if c.noSync {
		return 0, nil
	}
	return q.InsertSyncLog(ctx, dbq.InsertSyncLogParams{
		GroupID: c.groupID, EntityType: c.entityType, EntityID: c.entityID,
		MutationID: optStr(c.mutationID), ActorUserID: optStr(c.actor), CreatedAt: now,
	})
}

// notifications collects groups touched by a transaction so subscribers are
// nudged once after commit.
type notifications struct {
	seq   map[string]int64
	extra map[string][]string
	// alerts are Web Push notifications to send once committed.
	alerts []push.Event
	// private are nudges for one account only (its own settings).
	private []privateNudge
}

type privateNudge struct {
	userID, groupID string
	seq             int64
}

func (n *notifications) addPrivate(userID, groupID string, seq int64) {
	n.private = append(n.private, privateNudge{userID, groupID, seq})
}

func (n *notifications) alert(kind, groupID, entityID, actor string) {
	n.alerts = append(n.alerts, push.Event{Kind: kind, GroupID: groupID, EntityID: entityID, ActorUserID: actor})
}

func (n *notifications) add(groupID string, seq int64, extra ...string) {
	if n.seq == nil {
		n.seq, n.extra = map[string]int64{}, map[string][]string{}
	}
	if seq > n.seq[groupID] {
		n.seq[groupID] = seq
	}
	n.extra[groupID] = append(n.extra[groupID], extra...)
}

func (s *Service) flush(n *notifications) {
	for g, seq := range n.seq {
		s.Notify(g, seq, n.extra[g])
	}
	for _, p := range n.private {
		s.NotifyUser(p.userID, p.groupID, p.seq)
	}
	for _, a := range n.alerts {
		s.Alert(a)
	}
}
