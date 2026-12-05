package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/gbrzeczek/splittr/backend/internal/config"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	splmail "github.com/gbrzeczek/splittr/backend/internal/mail"
)

// AppInviteTTL is how long account-level invite links remain valid.
const AppInviteTTL = 14 * 24 * time.Hour

// Email delivery outcomes for emailed invites. The link works either way.
const (
	EmailSent   = "sent"
	EmailQuota  = "quota_exceeded"
	EmailFailed = "failed"
)

// AppInvite is an active account-level invite (never exposes the raw token).
type AppInvite struct {
	ID        string  `json:"id"`
	Email     *string `json:"email"`
	MaxUses   *int64  `json:"max_uses"`
	Uses      int64   `json:"uses"`
	CreatedBy string  `json:"created_by"`
	CreatedAt int64   `json:"created_at"`
	ExpiresAt int64   `json:"expires_at"`
}

func toAppInvite(i dbq.AppInvite) AppInvite {
	out := AppInvite{
		ID:        i.ID,
		Uses:      i.Uses,
		CreatedBy: i.CreatedBy,
		CreatedAt: i.CreatedAt,
		ExpiresAt: i.ExpiresAt,
	}
	if i.Email.Valid {
		s := i.Email.String
		out.Email = &s
	}
	if i.MaxUses.Valid {
		v := i.MaxUses.Int64
		out.MaxUses = &v
	}
	return out
}

// CreatedAppInvite carries the one-time view of a newly created app invite URL.
type CreatedAppInvite struct {
	Invite      AppInvite `json:"invite"`
	URL         string    `json:"url"`
	EmailStatus string    `json:"email_status,omitempty"`
}

// AppInvitePreview is shown to visitors opening an app-level /invite/:token link.
type AppInvitePreview struct {
	Kind      string `json:"kind"`
	InvitedBy string `json:"invited_by"`
}

// CreateAppInvite creates a shareable (multi-use) or emailed (single-use)
// invite to join Splittr without joining any group.
func (s *Service) CreateAppInvite(ctx context.Context, user dbq.User, rawEmail string) (CreatedAppInvite, error) {
	if s.cfg.RegistrationMode == config.RegistrationClosed {
		return CreatedAppInvite{}, ErrRegistrationClosed
	}
	email := NormalizeEmail(rawEmail)
	if email != "" {
		if err := validateEmail(email); err != nil {
			return CreatedAppInvite{}, err
		}
	}
	token, hash := NewToken()
	now := s.nowMs()
	var emailNull sql.NullString
	var maxUses sql.NullInt64
	if email != "" {
		emailNull = sql.NullString{String: email, Valid: true}
		maxUses = sql.NullInt64{Int64: 1, Valid: true}
	}
	id := uuid.Must(uuid.NewV7()).String()
	expiresAt := now + AppInviteTTL.Milliseconds()
	if err := s.q.CreateAppInvite(ctx, dbq.CreateAppInviteParams{
		ID:        id,
		TokenHash: hash,
		Email:     emailNull,
		MaxUses:   maxUses,
		CreatedBy: user.ID,
		CreatedAt: now,
		ExpiresAt: expiresAt,
	}); err != nil {
		return CreatedAppInvite{}, err
	}
	inv := dbq.AppInvite{
		ID: id, Email: emailNull, MaxUses: maxUses, CreatedBy: user.ID, CreatedAt: now, ExpiresAt: expiresAt,
	}
	out := CreatedAppInvite{
		Invite: toAppInvite(inv),
		URL:    s.cfg.Origin() + "/invite/" + token,
	}
	if email != "" {
		err := s.mail.Send(ctx, splmail.Message{
			To:      email,
			Subject: fmt.Sprintf("%s invited you to Splittr", user.Name),
			Text: fmt.Sprintf("Hi,\n\n%s invited you to join Splittr.\n\nCreate your account here:\n\n%s\n\n"+
				"The link works once and expires in 14 days. If you weren't expecting this, you can ignore it.\n",
				user.Name, out.URL),
		})
		switch {
		case err == nil:
			out.EmailStatus = EmailSent
		case errors.Is(err, splmail.ErrQuotaExceeded):
			out.EmailStatus = EmailQuota
		default:
			s.log.Warn("app invite email not sent", "err", err)
			out.EmailStatus = EmailFailed
		}
	}
	return out, nil
}

// ListAppInvites returns active app-level invites created by userID.
func (s *Service) ListAppInvites(ctx context.Context, userID string) ([]AppInvite, error) {
	rows, err := s.q.ListActiveAppInvites(ctx, dbq.ListActiveAppInvitesParams{
		CreatedBy: userID,
		ExpiresAt: s.nowMs(),
	})
	if err != nil {
		return nil, err
	}
	out := make([]AppInvite, 0, len(rows))
	for _, r := range rows {
		out = append(out, toAppInvite(r))
	}
	return out, nil
}

// RevokeAppInvite stops an app invite owned by userID from working.
func (s *Service) RevokeAppInvite(ctx context.Context, userID, inviteID string) error {
	n, err := s.q.RevokeAppInvite(ctx, dbq.RevokeAppInviteParams{
		RevokedAt: sql.NullInt64{Int64: s.nowMs(), Valid: true},
		ID:        inviteID,
		CreatedBy: userID,
	})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// PreviewAppInvite resolves an app invite token for /invite/:token preview.
func (s *Service) PreviewAppInvite(ctx context.Context, token string) (AppInvitePreview, error) {
	token = strings.TrimSpace(token)
	if token == "" || len(token) > 128 {
		return AppInvitePreview{}, ErrInvalidToken
	}
	inv, err := s.q.GetAppInviteByTokenHash(ctx, HashToken(token))
	if errors.Is(err, sql.ErrNoRows) {
		return AppInvitePreview{}, ErrInvalidToken
	}
	if err != nil {
		return AppInvitePreview{}, err
	}
	if inv.RevokedAt.Valid || inv.ExpiresAt <= s.nowMs() || (inv.MaxUses.Valid && inv.Uses >= inv.MaxUses.Int64) {
		return AppInvitePreview{}, ErrInvalidToken
	}
	inviter, err := s.q.GetUserName(ctx, inv.CreatedBy)
	if err != nil {
		return AppInvitePreview{}, err
	}
	return AppInvitePreview{Kind: "app", InvitedBy: inviter}, nil
}
