// Package groups implements groups, members (including placeholder "ghost"
// members), invites, guest links and group photos, plus the local-first sync
// protocol over them: idempotent outbox push, delta pull and the journal
// (audit_events + sync_log) every mutation is recorded in.
package groups

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/gbrzeczek/splittr/backend/internal/config"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/fx"
	"github.com/gbrzeczek/splittr/backend/internal/mail"
	"github.com/gbrzeczek/splittr/backend/internal/push"
	"github.com/gbrzeczek/splittr/backend/internal/storage"
)

// Error is a client-facing failure with an HTTP status and a stable code.
type Error struct {
	Status  int
	Code    string
	Message string
	Field   string
}

func (e *Error) Error() string { return "groups: " + e.Code }

func errNotFound() error {
	return &Error{404, "not_found", "This group doesn't exist or you're not a member.", ""}
}

func errForbidden(msg string) error { return &Error{403, "forbidden", msg, ""} }

func fieldErr(field, code, msg string) error { return &Error{422, code, msg, field} }

// Mailer sends email (implemented by *mail.Mailer).
type Mailer interface {
	Send(ctx context.Context, m mail.Message) error
}

// Service implements the group domain against SQLite.
type Service struct {
	db    *sql.DB
	q     *dbq.Queries
	cfg   config.Config
	mail  Mailer
	media *storage.Store
	log   *slog.Logger
	Now   func() time.Time
	// Notify is called after a commit that changed data of a group, with the
	// group's newest sync sequence. extra lists accounts that should hear
	// about it although they are no longer active members (they just left).
	Notify func(groupID string, seq int64, extra []string)
	// Alert is called after commit for changes members get a Web Push
	// notification about (new or edited expenses, new payments).
	Alert func(push.Event)
}

// NewService creates the group service.
func NewService(db *sql.DB, cfg config.Config, m Mailer, media *storage.Store, log *slog.Logger) *Service {
	return &Service{
		db: db, q: dbq.New(db), cfg: cfg, mail: m, media: media, log: log,
		Now:    time.Now,
		Notify: func(string, int64, []string) {},
		Alert:  func(push.Event) {},
	}
}

func (s *Service) nowMs() int64 { return s.Now().UnixMilli() }

// tx runs fn in a write transaction (BEGIN IMMEDIATE).
func (s *Service) tx(ctx context.Context, fn func(tx *sql.Tx, q *dbq.Queries) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx, s.q.WithTx(tx)); err != nil {
		return err
	}
	return tx.Commit()
}

// ---------------------------------------------------------------------------
// Wire types. The same shapes are used for pull responses and for the
// before/after snapshots in audit_events.

// Group is a group as members see it.
type Group struct {
	ID                    string   `json:"id"`
	Name                  string   `json:"name"`
	Kind                  string   `json:"kind"`
	DefaultCurrency       string   `json:"default_currency"`
	TripStartDate         *string  `json:"trip_start_date"`
	TripEndDate           *string  `json:"trip_end_date"`
	DefaultSplitMemberIDs []string `json:"default_split_member_ids"`
	// Photo is an opaque id that changes whenever the photo is replaced
	// (nil = no photo). The image itself is served by an authorized endpoint.
	Photo           *string `json:"photo"`
	GuestLinkActive bool    `json:"guest_link_active"`
	CreatedBy       string  `json:"created_by"`
	CreatedAt       int64   `json:"created_at"`
	Version         int64   `json:"version"`
	UpdatedAt       int64   `json:"updated_at"`
	DeletedAt       *int64  `json:"deleted_at"`
}

// Member is a group member. The private fields (personal budget and the
// notification mute) are only ever filled in for the viewer's own
// membership.
type Member struct {
	ID                  string  `json:"id"`
	GroupID             string  `json:"group_id"`
	UserID              *string `json:"user_id"`
	DisplayName         string  `json:"display_name"`
	Role                string  `json:"role"`
	PersonalBudgetMinor *int64  `json:"personal_budget_minor"`
	// PersonalBudgetCurrency is the currency the private budget counts in.
	PersonalBudgetCurrency *string `json:"personal_budget_currency"`
	// PushMuted mutes this group's Web Push notifications (own row only).
	PushMuted *bool  `json:"push_muted,omitempty"`
	JoinedAt  int64  `json:"joined_at"`
	LeftAt    *int64 `json:"left_at"`
	Version   int64  `json:"version"`
	UpdatedAt int64  `json:"updated_at"`
	DeletedAt *int64 `json:"deleted_at"`
	// PaymentInfo is the account's payment details (registered members
	// only; never in audit snapshots or the guest view).
	PaymentInfo []PaymentHandle `json:"payment_info,omitempty"`
}

func nullStr(n sql.NullString) *string {
	if !n.Valid {
		return nil
	}
	s := n.String
	return &s
}

func nullInt(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	v := n.Int64
	return &v
}

// photoID derives the opaque photo id from its storage path.
func photoID(p sql.NullString) *string {
	if !p.Valid || p.String == "" {
		return nil
	}
	base := p.String[strings.LastIndex(p.String, "/")+1:]
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	return &base
}

func toGroup(g dbq.Group) Group {
	ids := []string{}
	_ = json.Unmarshal([]byte(g.DefaultSplitMemberIdsJson), &ids)
	return Group{
		ID: g.ID, Name: g.Name, Kind: g.Kind, DefaultCurrency: g.DefaultCurrency,
		TripStartDate: nullStr(g.TripStartDate), TripEndDate: nullStr(g.TripEndDate),
		DefaultSplitMemberIDs: ids, Photo: photoID(g.PhotoPath),
		GuestLinkActive: len(g.GuestTokenHash) > 0,
		CreatedBy:       g.CreatedBy, CreatedAt: g.CreatedAt,
		Version: g.Version, UpdatedAt: g.UpdatedAt, DeletedAt: nullInt(g.DeletedAt),
	}
}

// toMember converts a member row for viewer (empty viewer = audit snapshot,
// which never carries private fields).
func toMember(m dbq.GroupMember, viewer string) Member {
	out := Member{
		ID: m.ID, GroupID: m.GroupID, UserID: nullStr(m.UserID), DisplayName: m.DisplayName,
		Role: m.Role, JoinedAt: m.JoinedAt, LeftAt: nullInt(m.LeftAt),
		Version: m.Version, UpdatedAt: m.UpdatedAt, DeletedAt: nullInt(m.DeletedAt),
	}
	if viewer != "" && m.UserID.Valid && m.UserID.String == viewer {
		out.PersonalBudgetMinor = nullInt(m.PersonalBudgetMinor)
		out.PersonalBudgetCurrency = nullStr(m.PersonalBudgetCurrency)
		muted := m.PushMuted != 0
		out.PushMuted = &muted
	}
	return out
}

// ---------------------------------------------------------------------------
// Membership checks.

func isActive(m dbq.GroupMember) bool { return !m.LeftAt.Valid && !m.DeletedAt.Valid }

// activeMembership returns the user's active membership in a live group, or
// a 404 (non-members cannot tell whether a group exists).
func activeMembership(ctx context.Context, q *dbq.Queries, groupID, userID string) (dbq.Group, dbq.GroupMember, error) {
	g, err := q.GetGroup(ctx, groupID)
	if errors.Is(err, sql.ErrNoRows) {
		return dbq.Group{}, dbq.GroupMember{}, errNotFound()
	}
	if err != nil {
		return dbq.Group{}, dbq.GroupMember{}, err
	}
	m, err := q.GetMembershipByUser(ctx, dbq.GetMembershipByUserParams{GroupID: groupID, UserID: sql.NullString{String: userID, Valid: true}})
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !isActive(m)) {
		return dbq.Group{}, dbq.GroupMember{}, errNotFound()
	}
	if err != nil {
		return dbq.Group{}, dbq.GroupMember{}, err
	}
	return g, m, nil
}

// RequireMember checks that userID is an active member of a live
// (not deleted) group.
func (s *Service) RequireMember(ctx context.Context, groupID, userID string) (dbq.Group, dbq.GroupMember, error) {
	g, m, err := activeMembership(ctx, s.q, groupID, userID)
	if err != nil {
		return g, m, err
	}
	if g.DeletedAt.Valid {
		return dbq.Group{}, dbq.GroupMember{}, errNotFound()
	}
	return g, m, nil
}

// ActiveMemberUserIDs lists the accounts that currently belong to a group.
func (s *Service) ActiveMemberUserIDs(ctx context.Context, groupID string) ([]string, error) {
	rows, err := s.q.ListActiveMemberUserIDs(ctx, groupID)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.String)
	}
	return out, nil
}

func newID() string { return uuid.Must(uuid.NewV7()).String() }

// validClientID accepts canonical, lower-case UUIDv7 ids minted by clients.
func validClientID(id string) bool {
	u, err := uuid.Parse(id)
	return err == nil && u.Version() == 7 && u.String() == id
}

// FXTable returns the cached exchange-rate table.
func (s *Service) FXTable(ctx context.Context) (fx.Table, error) { return fx.Load(ctx, s.q) }
