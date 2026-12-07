package groups

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"

	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/ledger"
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
// account ids, private budgets or link details. Members' payment details
// (which they chose to add) are shown so guests can pay them.
type GuestView struct {
	SharedBy    string        `json:"shared_by"`
	Group       GuestGroup    `json:"group"`
	Members     []GuestMember `json:"members"`
	Expenses    []Expense     `json:"expenses"`    // live ones, without account ids
	Settlements []Settlement  `json:"settlements"` // live ones, without account ids
	Categories  []Category    `json:"categories"`  // custom categories (deleted ones still label old expenses)
	// Balances (per currency, with suggested transfers) are computed on the
	// server so the guest page needs no ledger state of its own.
	Balances []ledger.CurrencyLedger `json:"balances"`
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
	ID string `json:"id"`
	// AvatarSeed keeps a person's avatar the same across groups without
	// exposing their account id: a hash of it, or the member id for placeholders.
	AvatarSeed  string `json:"avatar_seed"`
	DisplayName string `json:"display_name"`
	Placeholder bool   `json:"placeholder"`
	Left        bool   `json:"left"`
	// PaymentInfo is omitted when the member's account has none.
	PaymentInfo []PaymentHandle `json:"payment_info,omitempty"`
}

// guestAvatarSeed is an opaque, stable stand-in for a member's account id.
func guestAvatarSeed(memberID string, userID sql.NullString) string {
	if !userID.Valid {
		return memberID
	}
	sum := sha256.Sum256([]byte("splittr-avatar:" + userID.String))
	return hex.EncodeToString(sum[:12])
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
		Members: []GuestMember{}, Expenses: []Expense{}, Settlements: []Settlement{}, Categories: []Category{},
		Balances: []ledger.CurrencyLedger{},
	}
	ids := []string{}
	pay := paymentCache{}
	for _, m := range members {
		if m.DeletedAt.Valid {
			continue
		}
		ids = append(ids, m.ID)
		mm := toMember(m, "")
		if err := pay.fill(ctx, s.q, &mm); err != nil {
			return GuestView{}, err
		}
		v.Members = append(v.Members, GuestMember{ID: m.ID, AvatarSeed: guestAvatarSeed(m.ID, m.UserID), DisplayName: m.DisplayName, Placeholder: !m.UserID.Valid, Left: m.LeftAt.Valid, PaymentInfo: mm.PaymentInfo})
	}
	var data PullResult
	if err := s.fullGroupData(ctx, s.q, g.ID, &data); err != nil {
		return GuestView{}, err
	}
	var effects []ledger.CurrencyExpense
	for _, e := range data.Expenses {
		if e.DeletedAt != nil {
			continue
		}
		e.CreatedBy = nil
		v.Expenses = append(v.Expenses, e)
		r := ledger.CurrencyExpense{Currency: e.BaseCurrency}
		for _, p := range e.Payers {
			r.Payers = append(r.Payers, ledger.Share{MemberID: p.MemberID, Amount: p.AmountMinor})
		}
		for _, sh := range e.Shares {
			r.Shares = append(r.Shares, ledger.Share{MemberID: sh.MemberID, Amount: sh.AmountMinor})
		}
		effects = append(effects, r)
	}
	var sts []ledger.CurrencySettlement
	for _, st := range data.Settlements {
		if st.DeletedAt != nil {
			continue
		}
		st.CreatedBy = ""
		v.Settlements = append(v.Settlements, st)
		sts = append(sts, ledger.CurrencySettlement{Currency: st.BaseCurrency, From: st.FromMemberID, To: st.ToMemberID, Amount: st.BaseAmountMinor})
	}
	v.Categories = data.Categories
	if bal, err := ledger.SettleUp(ids, effects, sts); err == nil {
		v.Balances = bal
	} else {
		s.log.Warn("guest balances", "group", g.ID, "err", err)
	}
	return v, nil
}
