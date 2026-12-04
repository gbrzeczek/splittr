package groups

import (
	"context"
	"database/sql"
	"errors"

	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// GuestLink is the one-time view of a new guest link.
type GuestLink struct {
	URL string `json:"url"`
}

// RotateGuestLink creates the group's read-only guest link, replacing (and
// so revoking) any previous one. Only the token's hash is stored.
func (s *Service) RotateGuestLink(ctx context.Context, user dbq.User, groupID string) (GuestLink, error) {
	token, hash := auth.NewToken()
	err := s.setGuestToken(ctx, user, groupID, hash)
	if err != nil {
		return GuestLink{}, err
	}
	return GuestLink{URL: s.cfg.Origin() + "/g/" + token}, nil
}

// RevokeGuestLink turns the guest link off.
func (s *Service) RevokeGuestLink(ctx context.Context, user dbq.User, groupID string) error {
	return s.setGuestToken(ctx, user, groupID, nil)
}

func (s *Service) setGuestToken(ctx context.Context, user dbq.User, groupID string, hash []byte) error {
	var n notifications
	err := s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
		g, _, err := activeMembership(ctx, q, groupID, user.ID)
		if err != nil {
			return err
		}
		if g.DeletedAt.Valid {
			return errNotFound()
		}
		if hash == nil && len(g.GuestTokenHash) == 0 {
			return nil // already off
		}
		now := s.nowMs()
		sharedBy := sql.NullString{}
		if hash != nil {
			sharedBy = optStr(user.ID)
		}
		if err := q.SetGroupGuestToken(ctx, dbq.SetGroupGuestTokenParams{GuestTokenHash: hash, GuestSharedBy: sharedBy, UpdatedAt: now, ID: g.ID}); err != nil {
			return err
		}
		after, err := q.GetGroup(ctx, g.ID)
		if err != nil {
			return err
		}
		seq, err := record(ctx, q, now, change{
			groupID: g.ID, entityType: EntityGroup, entityID: g.ID, action: ActionUpdate,
			actor: user.ID, before: toGroup(g), after: toGroup(after),
		})
		if err != nil {
			return err
		}
		n.add(g.ID, seq)
		return nil
	})
	if err == nil {
		s.flush(&n)
	}
	return err
}

// GuestView is the read-only snapshot behind a guest link. It carries no
// account ids, private budgets or link details.
type GuestView struct {
	SharedBy string        `json:"shared_by"`
	Group    GuestGroup    `json:"group"`
	Members  []GuestMember `json:"members"`
}

// GuestGroup is the public part of a group.
type GuestGroup struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Kind            string  `json:"kind"`
	DefaultCurrency string  `json:"default_currency"`
	TripStartDate   *string `json:"trip_start_date"`
	TripEndDate     *string `json:"trip_end_date"`
	Photo           *string `json:"photo"`
	Version         int64   `json:"version"`
}

// GuestMember is a member as guests see it.
type GuestMember struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
	Placeholder bool   `json:"placeholder"`
	Left        bool   `json:"left"`
}

func errInvalidGuest() error {
	return &Error{404, "invalid_link", "This link no longer works. Ask for a new one.", ""}
}

func (s *Service) guestGroup(ctx context.Context, token string) (dbq.Group, error) {
	if token == "" || len(token) > 128 {
		return dbq.Group{}, errInvalidGuest()
	}
	g, err := s.q.GetGroupByGuestTokenHash(ctx, auth.HashToken(token))
	if errors.Is(err, sql.ErrNoRows) {
		return g, errInvalidGuest()
	}
	return g, err
}

// GuestSnapshot returns the read-only view for a guest token.
func (s *Service) GuestSnapshot(ctx context.Context, token string) (GuestView, error) {
	g, err := s.guestGroup(ctx, token)
	if err != nil {
		return GuestView{}, err
	}
	sharedBy := ""
	if g.GuestSharedBy.Valid {
		if sharedBy, err = s.q.GetUserName(ctx, g.GuestSharedBy.String); err != nil {
			return GuestView{}, err
		}
	}
	members, err := s.q.ListMembers(ctx, g.ID)
	if err != nil {
		return GuestView{}, err
	}
	v := GuestView{
		SharedBy: sharedBy,
		Group: GuestGroup{
			ID: g.ID, Name: g.Name, Kind: g.Kind, DefaultCurrency: g.DefaultCurrency,
			TripStartDate: nullStr(g.TripStartDate), TripEndDate: nullStr(g.TripEndDate),
			Photo: photoID(g.PhotoPath), Version: g.Version,
		},
		Members: []GuestMember{},
	}
	for _, m := range members {
		if m.DeletedAt.Valid {
			continue
		}
		v.Members = append(v.Members, GuestMember{ID: m.ID, DisplayName: m.DisplayName, Placeholder: !m.UserID.Valid, Left: m.LeftAt.Valid})
	}
	return v, nil
}
