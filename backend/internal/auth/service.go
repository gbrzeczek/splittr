// Package auth implements accounts, password and magic-link sign-in,
// passkeys (WebAuthn), sessions and brute-force protection.
package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"

	"github.com/gbrzeczek/splittr/backend/internal/config"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/ledger"
	"github.com/gbrzeczek/splittr/backend/internal/mail"
)

// Lifetimes.
const (
	// SessionTTL is 1 year (safely below browsers' 400-day cookie Max-Age cap).
	SessionTTL        = 365 * 24 * time.Hour
	sessionTouchStep  = time.Hour // refresh sliding expiry & cookie at most this often
	MagicLinkTTL      = 15 * time.Minute
	MagicLinkCooldown = 60 * time.Second // minimum interval between emailed links per account
	maxLinksPerWindow = 3                // max emailed links per account within MagicLinkTTL
	ceremonyTTL       = 5 * time.Minute
)

// Errors returned to API handlers.
var (
	ErrInvalidCredentials = errors.New("auth: invalid credentials")
	ErrInvalidToken       = errors.New("auth: invalid or expired link")
	ErrInviteRequired     = errors.New("auth: valid invite required")
	ErrRegistrationClosed = errors.New("auth: registration closed")
	ErrNoSession          = errors.New("auth: no session")
	ErrLastSignInMethod   = errors.New("auth: cannot remove the last sign-in method")
	ErrNotFound           = errors.New("auth: not found")
)

// LockedError means too many failed attempts; retry after RetryAfter.
type LockedError struct{ RetryAfter time.Duration }

func (e *LockedError) Error() string { return "auth: temporarily locked" }

// Mailer sends email (implemented by *mail.Mailer).
type Mailer interface {
	Send(ctx context.Context, m mail.Message) error
}

// Service implements authentication against SQLite.
type Service struct {
	db   *sql.DB
	q    *dbq.Queries
	mail Mailer
	cfg  config.Config
	wa   *webauthn.WebAuthn
	log  *slog.Logger
	Now  func() time.Time
	Go   func(func()) // runs background work (email); tests run it inline
}

// NewService creates the auth service.
func NewService(db *sql.DB, cfg config.Config, m Mailer, log *slog.Logger) (*Service, error) {
	wa, err := webauthn.New(&webauthn.Config{
		RPID:          cfg.BaseURL.Hostname(),
		RPDisplayName: "Splittr",
		RPOrigins:     []string{cfg.Origin()},
	})
	if err != nil {
		return nil, fmt.Errorf("webauthn: %w", err)
	}
	return &Service{
		db: db, q: dbq.New(db), mail: m, cfg: cfg, wa: wa, log: log,
		Now: time.Now,
		Go:  func(f func()) { go f() },
	}, nil
}

func (s *Service) nowMs() int64 { return s.Now().UnixMilli() }

// RegisterInput is the sign-up form.
type RegisterInput struct {
	Username        string
	Password        string
	Email           string // optional
	Name            string // optional, defaults to the username
	DefaultCurrency string // optional, defaults to EUR
	InviteToken     string // required once at least one account exists
}

// EffectiveRegistrationMode returns the active registration policy for new
// sign-ups: "open", "invite_only", or "closed". In invite_only mode, an empty
// database reports "open" so the first account can bootstrap the server.
func (s *Service) EffectiveRegistrationMode(ctx context.Context) (string, error) {
	switch s.cfg.RegistrationMode {
	case config.RegistrationOpen:
		return config.RegistrationOpen, nil
	case config.RegistrationClosed:
		return config.RegistrationClosed, nil
	default:
		hasUsers, err := s.q.UsersExist(ctx)
		if err != nil {
			return "", err
		}
		if !hasUsers {
			return config.RegistrationOpen, nil
		}
		return config.RegistrationInviteOnly, nil
	}
}

func (s *Service) checkInvite(ctx context.Context, q *dbq.Queries, token string, now int64) (bool, error) {
	switch s.cfg.RegistrationMode {
	case config.RegistrationOpen:
		token = strings.TrimSpace(token)
		if token != "" && len(token) <= 128 {
			ok, err := q.HasValidAppInvite(ctx, dbq.HasValidAppInviteParams{TokenHash: HashToken(token), ExpiresAt: now})
			if err != nil {
				return false, err
			}
			return ok, nil
		}
		return false, nil
	case config.RegistrationClosed:
		return false, ErrRegistrationClosed
	}
	hasUsers, err := q.UsersExist(ctx)
	if err != nil {
		return false, err
	}
	if !hasUsers {
		return false, nil // first account bootstraps a fresh instance
	}
	token = strings.TrimSpace(token)
	if token == "" || len(token) > 128 {
		return false, ErrInviteRequired
	}
	hash := HashToken(token)
	ok, err := q.HasValidGroupInvite(ctx, dbq.HasValidGroupInviteParams{TokenHash: hash, ExpiresAt: now})
	if err != nil {
		return false, err
	}
	if ok {
		return false, nil
	}
	appOK, err := q.HasValidAppInvite(ctx, dbq.HasValidAppInviteParams{TokenHash: hash, ExpiresAt: now})
	if err != nil {
		return false, err
	}
	if !appOK {
		return false, ErrInviteRequired
	}
	return true, nil
}

// Register creates an account with a password. Once at least one account
// exists, a valid group or app invite token is required in invite_only mode;
// existing accounts are unaffected. The returned bool reports whether an
// app-level invite token was consumed during registration.
func (s *Service) Register(ctx context.Context, in RegisterInput) (dbq.User, bool, error) {
	// Gate on the invite before validating uniqueness or spending Argon2id CPU
	// so uninvited callers cannot enumerate usernames/emails or starve logins.
	if _, err := s.checkInvite(ctx, s.q, in.InviteToken, s.nowMs()); err != nil {
		return dbq.User{}, false, err
	}

	username := NormalizeUsername(in.Username)
	if err := validateUsername(username); err != nil {
		return dbq.User{}, false, err
	}
	if err := validatePassword(in.Password); err != nil {
		return dbq.User{}, false, err
	}
	var email sql.NullString
	if e := NormalizeEmail(in.Email); e != "" {
		if err := validateEmail(e); err != nil {
			return dbq.User{}, false, err
		}
		email = sql.NullString{String: e, Valid: true}
	}
	name, err := validateName(in.Name)
	if err != nil {
		return dbq.User{}, false, err
	}
	if name == "" {
		name = username
	}
	currency := strings.ToUpper(strings.TrimSpace(in.DefaultCurrency))
	if currency == "" {
		currency = "EUR"
	}
	if !ledger.ValidCurrency(currency) {
		return dbq.User{}, false, &FieldError{"default_currency", "invalid", "Choose a valid currency."}
	}

	if taken, err := s.q.UsernameExists(ctx, username); err != nil {
		return dbq.User{}, false, err
	} else if taken {
		return dbq.User{}, false, &FieldError{"username", "taken", "That username is taken."}
	}
	if email.Valid {
		if taken, err := s.q.EmailExists(ctx, email); err != nil {
			return dbq.User{}, false, err
		} else if taken {
			return dbq.User{}, false, &FieldError{"email", "taken", "That email is already used by another account."}
		}
	}

	hash, err := HashPasswordContext(ctx, in.Password)
	if err != nil {
		return dbq.User{}, false, err
	}
	handle := make([]byte, 32)
	if _, err := rand.Read(handle); err != nil {
		return dbq.User{}, false, err
	}
	now := s.nowMs()
	id := uuid.Must(uuid.NewV7()).String()
	// Re-check invite/bootstrap atomically in a write transaction so two
	// concurrent requests on an empty DB or single-use app invite cannot both
	// bypass invite-only.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return dbq.User{}, false, err
	}
	defer tx.Rollback()
	q := s.q.WithTx(tx)
	isAppInvite, err := s.checkInvite(ctx, q, in.InviteToken, now)
	if err != nil {
		return dbq.User{}, false, err
	}
	err = q.CreateUser(ctx, dbq.CreateUserParams{
		ID: id, Username: username, Email: email,
		PasswordHash:    sql.NullString{String: hash, Valid: true},
		Name:            name,
		DefaultCurrency: currency,
		WebauthnHandle:  handle,
		CreatedAt:       now, UpdatedAt: now,
	})
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return dbq.User{}, false, &FieldError{"username", "taken", "That username or email is taken."}
		}
		return dbq.User{}, false, err
	}
	appInviteUsed := false
	if isAppInvite {
		used, err := q.UseAppInvite(ctx, dbq.UseAppInviteParams{
			AcceptedBy: sql.NullString{String: id, Valid: true},
			AcceptedAt: sql.NullInt64{Int64: now, Valid: true},
			TokenHash:  HashToken(strings.TrimSpace(in.InviteToken)),
			ExpiresAt:  now,
		})
		if err != nil {
			return dbq.User{}, false, err
		}
		if used == 0 && s.cfg.RegistrationMode == config.RegistrationInviteOnly {
			return dbq.User{}, false, ErrInviteRequired
		}
		appInviteUsed = used > 0
	}
	if err := tx.Commit(); err != nil {
		return dbq.User{}, false, err
	}
	u, err := s.q.GetUser(ctx, id)
	return u, appInviteUsed, err
}

// cooldown returns the lockout after the given number of consecutive failures.
func cooldown(failures int64) time.Duration {
	switch {
	case failures >= 15:
		return 60 * time.Minute
	case failures >= 10:
		return 15 * time.Minute
	case failures >= 5:
		return 5 * time.Minute
	}
	return 0
}

func (s *Service) lookupIdentifier(ctx context.Context, identifier string) (dbq.User, string, error) {
	if strings.Contains(identifier, "@") {
		e := NormalizeEmail(identifier)
		u, err := s.q.GetUserByEmail(ctx, sql.NullString{String: e, Valid: true})
		if errors.Is(err, sql.ErrNoRows) {
			return dbq.User{}, "i:" + e, nil
		}
		if err != nil {
			return dbq.User{}, "", err
		}
		return u, "u:" + u.ID, nil
	}
	n := NormalizeUsername(identifier)
	u, err := s.q.GetUserByUsername(ctx, n)
	if errors.Is(err, sql.ErrNoRows) {
		return dbq.User{}, "i:" + n, nil
	}
	if err != nil {
		return dbq.User{}, "", err
	}
	return u, "u:" + u.ID, nil
}

// Login verifies a username-or-email and password. Unknown accounts, wrong
// passwords and accounts without a password all return
// ErrInvalidCredentials after the same Argon2id work. Consecutive failures
// per account (or per unknown identifier) trigger progressive lockouts that
// persist across restarts.
func (s *Service) Login(ctx context.Context, identifier, password string) (dbq.User, error) {
	if len(identifier) > 254 || len(password) > 4*maxPasswordLen {
		return dbq.User{}, ErrInvalidCredentials
	}
	user, key, err := s.lookupIdentifier(ctx, identifier)
	if err != nil {
		return dbq.User{}, err
	}
	now := s.Now()
	th, err := s.q.GetLoginThrottle(ctx, key)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return dbq.User{}, err
	}
	if th.LockedUntil > now.UnixMilli() {
		return dbq.User{}, &LockedError{RetryAfter: time.Duration(th.LockedUntil-now.UnixMilli()) * time.Millisecond}
	}

	hash := dummyHash
	if user.ID != "" && user.PasswordHash.Valid {
		hash = user.PasswordHash.String
	}
	ok, err := VerifyPasswordContext(ctx, password, hash)
	if err != nil {
		return dbq.User{}, err
	}
	if ok && user.ID != "" && user.PasswordHash.Valid {
		if err := s.q.DeleteLoginThrottle(ctx, key); err != nil {
			return dbq.User{}, err
		}
		return user, nil
	}

	failures := th.FailedCount + 1
	locked := int64(0)
	if d := cooldown(failures); d > 0 {
		locked = now.Add(d).UnixMilli()
	}
	if err := s.q.UpsertLoginThrottle(ctx, dbq.UpsertLoginThrottleParams{
		Key: key, FailedCount: failures, LockedUntil: locked, UpdatedAt: now.UnixMilli(),
	}); err != nil {
		return dbq.User{}, err
	}
	return dbq.User{}, ErrInvalidCredentials
}

// CreateSession starts a session and returns its bearer token.
func (s *Service) CreateSession(ctx context.Context, userID, userAgent string) (string, error) {
	token, hash := NewToken()
	now := s.nowMs()
	if len(userAgent) > 256 {
		userAgent = userAgent[:256]
	}
	err := s.q.CreateSession(ctx, dbq.CreateSessionParams{
		ID: uuid.Must(uuid.NewV7()).String(), TokenHash: hash, UserID: userID,
		UserAgent: userAgent, CreatedAt: now, LastSeenAt: now,
		ExpiresAt: now + SessionTTL.Milliseconds(),
	})
	return token, err
}

// Authenticate resolves a session token to its session and user and slides
// the expiry forward at most once per sessionTouchStep. The returned bool
// reports whether the session was slid forward so callers can re-issue the
// session cookie with a fresh Max-Age.
func (s *Service) Authenticate(ctx context.Context, token string) (dbq.Session, dbq.User, bool, error) {
	if token == "" || len(token) > 128 {
		return dbq.Session{}, dbq.User{}, false, ErrNoSession
	}
	now := s.nowMs()
	sess, err := s.q.GetSessionByTokenHash(ctx, dbq.GetSessionByTokenHashParams{TokenHash: HashToken(token), ExpiresAt: now})
	if errors.Is(err, sql.ErrNoRows) {
		return dbq.Session{}, dbq.User{}, false, ErrNoSession
	}
	if err != nil {
		return dbq.Session{}, dbq.User{}, false, err
	}
	touched := false
	if now-sess.LastSeenAt > sessionTouchStep.Milliseconds() {
		sess.LastSeenAt, sess.ExpiresAt = now, now+SessionTTL.Milliseconds()
		if err := s.q.TouchSession(ctx, dbq.TouchSessionParams{LastSeenAt: sess.LastSeenAt, ExpiresAt: sess.ExpiresAt, ID: sess.ID}); err != nil {
			return dbq.Session{}, dbq.User{}, false, err
		}
		touched = true
	}
	user, err := s.q.GetUser(ctx, sess.UserID)
	if err != nil {
		return dbq.Session{}, dbq.User{}, false, err
	}
	return sess, user, touched, nil
}

// SessionValid checks that token refers to an active, unexpired session
// without touching last_seen_at (used by long-lived SSE streams whose response
// headers are already flushed and cannot re-issue Set-Cookie).
func (s *Service) SessionValid(ctx context.Context, token string) error {
	if token == "" || len(token) > 128 {
		return ErrNoSession
	}
	_, err := s.q.GetSessionByTokenHash(ctx, dbq.GetSessionByTokenHashParams{TokenHash: HashToken(token), ExpiresAt: s.nowMs()})
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNoSession
	}
	return err
}

// Logout ends one session.
func (s *Service) Logout(ctx context.Context, sessionID string) error {
	return s.q.DeleteSession(ctx, sessionID)
}

// LogoutAll ends every session of a user ("Sign out all devices").
func (s *Service) LogoutAll(ctx context.Context, userID string) error {
	return s.q.DeleteUserSessions(ctx, userID)
}

// ChangePassword sets a new password. The current password is required when
// the account has one. All other sessions are signed out.
func (s *Service) ChangePassword(ctx context.Context, user dbq.User, sessionID, current, next string) error {
	if user.PasswordHash.Valid {
		ok, err := VerifyPasswordContext(ctx, current, user.PasswordHash.String)
		if err != nil {
			return err
		}
		if !ok {
			return &FieldError{"current_password", "wrong", "Your current password is not correct."}
		}
	}
	if err := validatePassword(next); err != nil {
		return err
	}
	hash, err := HashPasswordContext(ctx, next)
	if err != nil {
		return err
	}
	if err := s.q.UpdateUserPassword(ctx, dbq.UpdateUserPasswordParams{
		PasswordHash: sql.NullString{String: hash, Valid: true}, UpdatedAt: s.nowMs(), ID: user.ID,
	}); err != nil {
		return err
	}
	return s.q.DeleteOtherUserSessions(ctx, dbq.DeleteOtherUserSessionsParams{UserID: user.ID, ID: sessionID})
}

// UpdateProfile changes the display name and default currency.
func (s *Service) UpdateProfile(ctx context.Context, userID, name, currency string) (dbq.User, error) {
	name, err := validateName(name)
	if err != nil {
		return dbq.User{}, err
	}
	if name == "" {
		return dbq.User{}, &FieldError{"name", "required", "Enter your name."}
	}
	currency = strings.ToUpper(strings.TrimSpace(currency))
	if !ledger.ValidCurrency(currency) {
		return dbq.User{}, &FieldError{"default_currency", "invalid", "Choose a valid currency."}
	}
	if err := s.q.UpdateUserProfile(ctx, dbq.UpdateUserProfileParams{Name: name, DefaultCurrency: currency, UpdatedAt: s.nowMs(), ID: userID}); err != nil {
		return dbq.User{}, err
	}
	return s.q.GetUser(ctx, userID)
}

// Purpose of an emailed link.
const (
	PurposeLogin = "login"
	PurposeReset = "reset"
)

// RequestEmailLink emails a single-use sign-in or password-reset link if an
// account with that email exists. It always returns immediately and the
// same way, so the response reveals nothing about which emails exist.
func (s *Service) RequestEmailLink(email, purpose string) {
	email = NormalizeEmail(email)
	if validateEmail(email) != nil || (purpose != PurposeLogin && purpose != PurposeReset) {
		return
	}
	s.Go(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := s.sendEmailLink(ctx, email, purpose); err != nil {
			s.log.Warn("email link not sent", "purpose", purpose, "err", err)
		}
	})
}

func (s *Service) sendEmailLink(ctx context.Context, email, purpose string) error {
	user, err := s.q.GetUserByEmail(ctx, sql.NullString{String: email, Valid: true})
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	now := s.nowMs()
	// Per-account cooldown + window cap so knowing an email cannot flood a
	// user's inbox or drain MAIL_DAILY_LIMIT. Silently skip to preserve
	// uniform 202 anti-enumeration responses.
	if n, err := s.q.CountRecentMagicLinks(ctx, dbq.CountRecentMagicLinksParams{
		UserID: user.ID, CreatedAt: now - MagicLinkCooldown.Milliseconds(),
	}); err != nil {
		return err
	} else if n > 0 {
		return nil
	}
	if n, err := s.q.CountRecentMagicLinks(ctx, dbq.CountRecentMagicLinksParams{
		UserID: user.ID, CreatedAt: now - MagicLinkTTL.Milliseconds(),
	}); err != nil {
		return err
	} else if n >= maxLinksPerWindow {
		return nil
	}
	token, hash := NewToken()
	if err := s.q.CreateMagicLink(ctx, dbq.CreateMagicLinkParams{
		ID: uuid.Must(uuid.NewV7()).String(), TokenHash: hash, UserID: user.ID,
		Purpose: purpose, CreatedAt: now, ExpiresAt: now + MagicLinkTTL.Milliseconds(),
	}); err != nil {
		return err
	}
	// The token travels in the URL fragment, which browsers never send to
	// servers or put in Referer headers, so it cannot leak into access logs.
	var msg mail.Message
	if purpose == PurposeLogin {
		msg = mail.Message{
			To:      email,
			Subject: "Your Splittr sign-in link",
			Text: fmt.Sprintf("Hi %s,\n\nTap this link to sign in to Splittr:\n\n%s/auth/magic#token=%s\n\n"+
				"It works once and expires in 15 minutes. If you didn't ask for it, you can ignore this email.\n",
				user.Name, s.cfg.Origin(), token),
		}
	} else {
		msg = mail.Message{
			To:      email,
			Subject: "Reset your Splittr password",
			Text: fmt.Sprintf("Hi %s,\n\nTap this link to choose a new Splittr password:\n\n%s/auth/reset#token=%s\n\n"+
				"It works once and expires in 15 minutes. If you didn't ask for it, you can ignore this email.\n",
				user.Name, s.cfg.Origin(), token),
		}
	}
	return s.mail.Send(ctx, msg)
}

// ConsumeMagicLink redeems a sign-in link and returns its user.
func (s *Service) ConsumeMagicLink(ctx context.Context, token string) (dbq.User, error) {
	userID, err := s.consume(ctx, token, PurposeLogin)
	if err != nil {
		return dbq.User{}, err
	}
	return s.q.GetUser(ctx, userID)
}

// ResetPassword redeems a reset link, sets the new password and signs out
// every existing session.
func (s *Service) ResetPassword(ctx context.Context, token, password string) (dbq.User, error) {
	if err := validatePassword(password); err != nil {
		return dbq.User{}, err
	}
	userID, err := s.consume(ctx, token, PurposeReset)
	if err != nil {
		return dbq.User{}, err
	}
	hash, err := HashPasswordContext(ctx, password)
	if err != nil {
		return dbq.User{}, err
	}
	if err := s.q.UpdateUserPassword(ctx, dbq.UpdateUserPasswordParams{
		PasswordHash: sql.NullString{String: hash, Valid: true}, UpdatedAt: s.nowMs(), ID: userID,
	}); err != nil {
		return dbq.User{}, err
	}
	if err := s.q.DeleteUserSessions(ctx, userID); err != nil {
		return dbq.User{}, err
	}
	// A successful reset also clears any lockout on the account.
	if err := s.q.DeleteLoginThrottle(ctx, "u:"+userID); err != nil {
		return dbq.User{}, err
	}
	return s.q.GetUser(ctx, userID)
}

func (s *Service) consume(ctx context.Context, token, purpose string) (string, error) {
	if token == "" || len(token) > 128 {
		return "", ErrInvalidToken
	}
	now := s.nowMs()
	userID, err := s.q.ConsumeMagicLink(ctx, dbq.ConsumeMagicLinkParams{
		UsedAt: sql.NullInt64{Int64: now, Valid: true}, TokenHash: HashToken(token), Purpose: purpose, ExpiresAt: now,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrInvalidToken
	}
	return userID, err
}

// Cleanup deletes expired sessions, links, ceremonies and stale throttles.
func (s *Service) Cleanup(ctx context.Context) error {
	now := s.nowMs()
	return errors.Join(
		s.q.DeleteExpiredSessions(ctx, now),
		s.q.DeleteExpiredMagicLinks(ctx, now),
		s.q.DeleteExpiredCeremonies(ctx, now),
		s.q.DeleteStaleLoginThrottles(ctx, dbq.DeleteStaleLoginThrottlesParams{
			UpdatedAt: now - (24 * time.Hour).Milliseconds(), LockedUntil: now,
		}),
	)
}

// User loads an account by id.
func (s *Service) User(ctx context.Context, id string) (dbq.User, error) { return s.q.GetUser(ctx, id) }
