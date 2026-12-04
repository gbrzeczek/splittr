package groups

import (
	"context"
	"encoding/json"
	"math"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// ActivityEntry is one audit event as members see it in the activity log.
type ActivityEntry struct {
	Seq        int64           `json:"seq"`
	EntityType string          `json:"entity_type"`
	EntityID   string          `json:"entity_id"`
	Action     string          `json:"action"`
	ActorName  *string         `json:"actor_name"` // nil = Splittr itself (e.g. a recurring expense)
	Before     json.RawMessage `json:"before"`
	After      json.RawMessage `json:"after"`
	CreatedAt  int64           `json:"created_at"`
}

// ActivityPage is a page of the activity log, newest first.
type ActivityPage struct {
	Entries []ActivityEntry `json:"entries"`
	// Next is the cursor for older entries (0 when there are none).
	Next int64 `json:"next"`
}

const maxActivityPage = 100

// Activity lists a group's audit log for an active member, newest first,
// before the given sequence (0 = from the newest).
func (s *Service) Activity(ctx context.Context, user dbq.User, groupID string, before int64, limit int) (ActivityPage, error) {
	if _, _, err := s.RequireMember(ctx, groupID, user.ID); err != nil {
		return ActivityPage{}, err
	}
	if limit <= 0 || limit > maxActivityPage {
		limit = maxActivityPage
	}
	if before <= 0 {
		before = math.MaxInt64
	}
	rows, err := s.q.ListGroupAudit(ctx, dbq.ListGroupAuditParams{GroupID: groupID, Seq: before, Limit: int64(limit)})
	if err != nil {
		return ActivityPage{}, err
	}
	out := ActivityPage{Entries: make([]ActivityEntry, 0, len(rows))}
	for _, r := range rows {
		e := ActivityEntry{
			Seq: r.Seq, EntityType: r.EntityType, EntityID: r.EntityID, Action: r.Action,
			ActorName: nullStr(r.ActorName), Before: json.RawMessage("null"), After: json.RawMessage("null"),
			CreatedAt: r.CreatedAt,
		}
		if r.BeforeJson.Valid {
			e.Before = json.RawMessage(r.BeforeJson.String)
		}
		if r.AfterJson.Valid {
			e.After = json.RawMessage(r.AfterJson.String)
		}
		out.Entries = append(out.Entries, e)
	}
	if len(rows) == limit {
		out.Next = rows[len(rows)-1].Seq
	}
	return out, nil
}
