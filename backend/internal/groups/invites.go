package groups

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	splmail "github.com/gbrzeczek/splittr/backend/internal/mail"
)

// InviteTTL is how long invite links work.
const InviteTTL = 14 * 24 * time.Hour

// Invite is an active invite as members see it (never the token).
type Invite struct {
	ID            string  `json:"id"`
	GroupID       string  `json:"group_id"`
	Email         *string `json:"email"`
	ClaimMemberID *string `json:"claim_member_id"`
	MaxUses       *int64  `json:"max_uses"`
	Uses          int64   `json:"uses"`
	CreatedBy     string  `json:"created_by"`
	CreatedAt     int64   `json:"created_at"`
	ExpiresAt     int64   `json:"expires_at"`
}

func toInvite(i dbq.GroupInvite) Invite {
	return Invite{
		ID: i.ID, GroupID: i.GroupID, Email: nullStr(i.Email), ClaimMemberID: nullStr(i.ClaimMemberID),
		MaxUses: nullInt(i.MaxUses), Uses: i.Uses, CreatedBy: i.CreatedBy, CreatedAt: i.CreatedAt, ExpiresAt: i.ExpiresAt,
	}
}

// Email delivery outcomes for email invites. The link works either way.
const (
	EmailSent   = "sent"
	EmailQuota  = "quota_exceeded"
	EmailFailed = "failed"
)

// CreatedInvite carries the one-time view of a new invite's link.
type CreatedInvite struct {
	Invite      Invite `json:"invite"`
	URL         string `json:"url"`
	EmailStatus string `json:"email_status,omitempty"`
}

// InviteInput configures a new invite. Without email or claim member it is a
// shareable multi-use link; with either it works once.
type InviteInput struct {
	Email         string
	ClaimMemberID string
}

// CreateInvite creates an invite link (and emails it when an address is
// given, within the daily mail quota).
func (s *Service) CreateInvite(ctx context.Context, user dbq.User, groupID string, in InviteInput) (CreatedInvite, error) {
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if email != "" {
		a, err := mail.ParseAddress(email)
		if err != nil || a.Address != email || len(email) > 254 {
			return CreatedInvite{}, fieldErr("email", "invalid", "Enter a valid email address.")
		}
	}
	token, hash := auth.NewToken()
	var inv dbq.GroupInvite
	var g dbq.Group
	err := s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
		var err error
		g, _, err = activeMembership(ctx, q, groupID, user.ID)
		if err != nil {
			return err
		}
		if g.DeletedAt.Valid {
			return errNotFound()
		}
		if in.ClaimMemberID != "" {
			mem, err := q.GetMember(ctx, in.ClaimMemberID)
			if errors.Is(err, sql.ErrNoRows) || (err == nil && (mem.GroupID != groupID || mem.UserID.Valid || mem.DeletedAt.Valid)) {
				return fieldErr("claim_member_id", "invalid", "Choose a placeholder member of this group.")
			}
			if err != nil {
				return err
			}
		}
		now := s.nowMs()
		maxUses := sql.NullInt64{}
		if email != "" || in.ClaimMemberID != "" {
			maxUses = sql.NullInt64{Int64: 1, Valid: true}
		}
		id := newID()
		if err := q.CreateInvite(ctx, dbq.CreateInviteParams{
			ID: id, GroupID: groupID, TokenHash: hash, Email: optStr(email), ClaimMemberID: optStr(in.ClaimMemberID),
			MaxUses: maxUses, CreatedBy: user.ID, CreatedAt: now, ExpiresAt: now + InviteTTL.Milliseconds(),
		}); err != nil {
			return err
		}
		inv = dbq.GroupInvite{ID: id, GroupID: groupID, Email: optStr(email), ClaimMemberID: optStr(in.ClaimMemberID),
			MaxUses: maxUses, CreatedBy: user.ID, CreatedAt: now, ExpiresAt: now + InviteTTL.Milliseconds()}
		_, err = record(ctx, q, now, change{
			groupID: groupID, entityType: EntityInvite, entityID: id, action: ActionCreate,
			actor: user.ID, after: toInvite(inv), noSync: true,
		})
		return err
	})
	if err != nil {
		return CreatedInvite{}, err
	}
	out := CreatedInvite{Invite: toInvite(inv), URL: s.cfg.Origin() + "/invite/" + token}
	if email != "" {
		err := s.mail.Send(ctx, splmail.Message{
			To:      email,
			Subject: fmt.Sprintf("%s invited you to %s on Splittr", user.Name, g.Name),
			Text: fmt.Sprintf("Hi,\n\n%s invited you to split expenses in \"%s\" on Splittr.\n\nJoin here:\n\n%s\n\n"+
				"The link works once and expires in 14 days. If you weren't expecting this, you can ignore it.\n",
				user.Name, g.Name, out.URL),
		})
		switch {
		case err == nil:
			out.EmailStatus = EmailSent
		case errors.Is(err, splmail.ErrQuotaExceeded):
			out.EmailStatus = EmailQuota
		default:
			s.log.Warn("invite email not sent", "err", err)
			out.EmailStatus = EmailFailed
		}
	}
	return out, nil
}

// ListInvites returns a group's active invites.
func (s *Service) ListInvites(ctx context.Context, user dbq.User, groupID string) ([]Invite, error) {
	if _, _, err := s.RequireMember(ctx, groupID, user.ID); err != nil {
		return nil, err
	}
	rows, err := s.q.ListActiveInvites(ctx, dbq.ListActiveInvitesParams{GroupID: groupID, ExpiresAt: s.nowMs()})
	if err != nil {
		return nil, err
	}
	out := make([]Invite, 0, len(rows))
	for _, r := range rows {
		out = append(out, toInvite(r))
	}
	return out, nil
}

// RevokeInvite stops an invite link from working.
func (s *Service) RevokeInvite(ctx context.Context, user dbq.User, groupID, inviteID string) error {
	return s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
		g, _, err := activeMembership(ctx, q, groupID, user.ID)
		if err != nil {
			return err
		}
		if g.DeletedAt.Valid {
			return errNotFound()
		}
		now := s.nowMs()
		n, err := q.RevokeInvite(ctx, dbq.RevokeInviteParams{RevokedAt: sql.NullInt64{Int64: now, Valid: true}, ID: inviteID, GroupID: groupID})
		if err != nil {
			return err
		}
		if n == 0 {
			return &Error{404, "not_found", "No such invite.", ""}
		}
		_, err = record(ctx, q, now, change{
			groupID: groupID, entityType: EntityInvite, entityID: inviteID, action: ActionDelete,
			actor: user.ID, noSync: true,
		})
		return err
	})
}

func errInvalidInvite() error {
	return &Error{404, "invalid_invite", "This invite link is invalid, used up or has expired.", ""}
}

// validInvite resolves a token to a usable invite and its live group.
func (s *Service) validInvite(ctx context.Context, q *dbq.Queries, token string) (dbq.GroupInvite, dbq.Group, error) {
	if token == "" || len(token) > 128 {
		return dbq.GroupInvite{}, dbq.Group{}, errInvalidInvite()
	}
	inv, err := q.GetInviteByTokenHash(ctx, auth.HashToken(token))
	if errors.Is(err, sql.ErrNoRows) {
		return inv, dbq.Group{}, errInvalidInvite()
	}
	if err != nil {
		return inv, dbq.Group{}, err
	}
	if inv.RevokedAt.Valid || inv.ExpiresAt <= s.nowMs() || (inv.MaxUses.Valid && inv.Uses >= inv.MaxUses.Int64) {
		return inv, dbq.Group{}, errInvalidInvite()
	}
	g, err := q.GetGroup(ctx, inv.GroupID)
	if err != nil {
		return inv, g, err
	}
	if g.DeletedAt.Valid {
		return inv, g, errInvalidInvite()
	}
	return inv, g, nil
}

// InvitePreview is what someone holding an invite link sees before joining.
type InvitePreview struct {
	Kind          string        `json:"kind"`
	GroupName     string        `json:"group_name"`
	GroupKind     string        `json:"group_kind"`
	TripStartDate *string       `json:"trip_start_date"`
	TripEndDate   *string       `json:"trip_end_date"`
	InvitedBy     string        `json:"invited_by"`
	MemberNames   []string      `json:"member_names"` // people who joined
	Placeholders  []Placeholder `json:"placeholders"` // unclaimed placeholder members
	ClaimMemberID *string       `json:"claim_member_id"`
	// AlreadyMember is set when the signed-in viewer already belongs to the group.
	AlreadyMember bool    `json:"already_member"`
	GroupID       *string `json:"group_id"` // only for members
}

// Placeholder is a ghost member someone can claim on joining.
type Placeholder struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
}

// PreviewInvite describes the group behind an invite. viewerID may be "".
func (s *Service) PreviewInvite(ctx context.Context, token, viewerID string) (InvitePreview, error) {
	inv, g, err := s.validInvite(ctx, s.q, token)
	if err != nil {
		return InvitePreview{}, err
	}
	members, err := s.q.ListMembers(ctx, g.ID)
	if err != nil {
		return InvitePreview{}, err
	}
	inviter, err := s.q.GetUserName(ctx, inv.CreatedBy)
	if err != nil {
		return InvitePreview{}, err
	}
	p := InvitePreview{
		Kind: "group", GroupName: g.Name, GroupKind: g.Kind, TripStartDate: nullStr(g.TripStartDate), TripEndDate: nullStr(g.TripEndDate),
		InvitedBy: inviter, MemberNames: []string{}, Placeholders: []Placeholder{}, ClaimMemberID: nullStr(inv.ClaimMemberID),
	}
	for _, m := range members {
		if !isActive(m) {
			continue
		}
		if m.UserID.Valid {
			p.MemberNames = append(p.MemberNames, m.DisplayName)
			if viewerID != "" && m.UserID.String == viewerID {
				p.AlreadyMember = true
				id := g.ID
				p.GroupID = &id
			}
		} else {
			p.Placeholders = append(p.Placeholders, Placeholder{ID: m.ID, DisplayName: m.DisplayName})
		}
	}
	return p, nil
}

// AcceptInvite adds the user to the invite's group. With claimMemberID they
// take over that placeholder member, so everything recorded for it becomes
// theirs. Someone who left earlier gets their old membership back.
func (s *Service) AcceptInvite(ctx context.Context, user dbq.User, token, claimMemberID string) (string, error) {
	var n notifications
	var groupID string
	err := s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
		inv, g, err := s.validInvite(ctx, q, token)
		if err != nil {
			return err
		}
		groupID = g.ID
		now := s.nowMs()
		existing, err := q.GetMembershipByUser(ctx, dbq.GetMembershipByUserParams{GroupID: g.ID, UserID: optStr(user.ID)})
		switch {
		case err == nil && isActive(existing):
			return nil // already a member; the invite is not used up
		case err == nil && existing.DeletedAt.Valid:
			return errForbidden("You can't rejoin this group.")
		case err != nil && !errors.Is(err, sql.ErrNoRows):
			return err
		}
		rejoin := err == nil // left earlier
		var before *Member
		var memberID, action string
		switch {
		case rejoin:
			// Their old row keeps their history; claiming another
			// placeholder would give one person two members.
			b := toMember(existing, "")
			before, memberID, action = &b, existing.ID, ActionUpdate
			if err := q.RejoinMember(ctx, dbq.RejoinMemberParams{DisplayName: user.Name, UpdatedAt: now, ID: existing.ID}); err != nil {
				return err
			}
		case claimMemberID != "":
			ghost, err := q.GetMember(ctx, claimMemberID)
			if errors.Is(err, sql.ErrNoRows) || (err == nil && ghost.GroupID != g.ID) {
				return fieldErr("claim_member_id", "invalid", "Choose a placeholder member of this group.")
			}
			if err != nil {
				return err
			}
			b := toMember(ghost, "")
			before, memberID, action = &b, ghost.ID, ActionUpdate
			n, err := q.ClaimGhostMember(ctx, dbq.ClaimGhostMemberParams{
				UserID: optStr(user.ID), DisplayName: user.Name, UpdatedAt: now, ID: ghost.ID, GroupID: g.ID,
			})
			if err != nil {
				return err
			}
			if n == 0 {
				return &Error{409, "already_claimed", "Someone already claimed this member. Pick another or join as yourself.", "claim_member_id"}
			}
		default:
			memberID, action = newID(), ActionCreate
			if err := q.CreateMember(ctx, dbq.CreateMemberParams{
				ID: memberID, GroupID: g.ID, UserID: optStr(user.ID), DisplayName: user.Name,
				Role: RoleMember, JoinedAt: now, UpdatedAt: now,
			}); err != nil {
				return err
			}
		}
		used, err := q.UseInvite(ctx, dbq.UseInviteParams{
			AcceptedBy: optStr(user.ID), AcceptedAt: sql.NullInt64{Int64: now, Valid: true}, ID: inv.ID, ExpiresAt: now,
		})
		if err != nil {
			return err
		}
		if used == 0 {
			return errInvalidInvite()
		}
		after, err := q.GetMember(ctx, memberID)
		if err != nil {
			return err
		}
		c := change{
			groupID: g.ID, entityType: EntityMember, entityID: memberID, action: action,
			actor: user.ID, after: toMember(after, ""),
		}
		if before != nil {
			c.before = *before
		}
		seq, err := record(ctx, q, now, c)
		if err != nil {
			return err
		}
		n.add(g.ID, seq)
		return nil
	})
	if err != nil {
		return "", err
	}
	s.flush(&n)
	return groupID, nil
}
