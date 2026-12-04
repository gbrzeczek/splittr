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
	GroupIDs []string `json:"group_ids"`
	Groups   []Group  `json:"groups"`
	Members  []Member `json:"members"`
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
	out := PullResult{Seq: upto, GroupIDs: []string{}, Groups: []Group{}, Members: []Member{}}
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
			out.Members = append(out.Members, toMember(m, userID))
		}
	}
	if len(delta) == 0 {
		return out, nil
	}
	changes, err := q.ListChangesSince(ctx, dbq.ListChangesSinceParams{Seq: since, Seq_2: upto, GroupIds: delta, Limit: maxPullChanges})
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
			out.Members = append(out.Members, toMember(m, userID))
		}
	}
	return out, nil
}
