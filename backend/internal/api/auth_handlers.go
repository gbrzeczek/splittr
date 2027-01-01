package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/config"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/groups"
)

const (
	ceremonyCookie = "splittr_webauthn"
)

func (s *Server) sessionCookieName() string {
	if s.cfg.CookieSecure() {
		return "__Host-splittr_session"
	}
	return "splittr_session"
}

func replaceCookie(w http.ResponseWriter, ck *http.Cookie) {
	// Drop any earlier Set-Cookie for the same name in this response (e.g. a
	// sliding refresh in middleware superseded by logout-all or password rotation).
	prefix := ck.Name + "="
	existing := w.Header().Values("Set-Cookie")
	if len(existing) > 0 {
		w.Header().Del("Set-Cookie")
		for _, v := range existing {
			if !strings.HasPrefix(v, prefix) {
				w.Header().Add("Set-Cookie", v)
			}
		}
	}
	http.SetCookie(w, ck)
}

func (s *Server) setSessionCookie(w http.ResponseWriter, token string) {
	replaceCookie(w, &http.Cookie{
		Name: s.sessionCookieName(), Value: token, Path: "/",
		MaxAge: int(auth.SessionTTL.Seconds()), HttpOnly: true,
		Secure: s.cfg.CookieSecure(), SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) clearCookie(w http.ResponseWriter, name, path string) {
	replaceCookie(w, &http.Cookie{
		Name: name, Value: "", Path: path, MaxAge: -1, HttpOnly: true,
		Secure: s.cfg.CookieSecure(), SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) sessionToken(r *http.Request) string {
	c, err := r.Cookie(s.sessionCookieName())
	if err != nil {
		return ""
	}
	return c.Value
}

type sessionInfo struct {
	session dbq.Session
	user    dbq.User
}

// requireSession authenticates the request from its session cookie and
// re-issues the cookie whenever the server slides the session expiry forward.
func (s *Server) requireSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := s.sessionToken(r)
		sess, user, touched, err := s.auth.Authenticate(r.Context(), tok)
		if errors.Is(err, auth.ErrNoSession) {
			writeError(w, http.StatusUnauthorized, "unauthenticated", "Please sign in.")
			return
		}
		if err != nil {
			s.internal(w, r, err)
			return
		}
		if touched {
			s.setSessionCookie(w, tok)
		}
		ctx := context.WithValue(r.Context(), ctxSession, &sessionInfo{sess, user})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func current(r *http.Request) *sessionInfo {
	si, _ := r.Context().Value(ctxSession).(*sessionInfo)
	return si
}

func (s *Server) internal(w http.ResponseWriter, r *http.Request, err error) {
	s.log.ErrorContext(r.Context(), "internal error", "err", err)
	writeError(w, http.StatusInternalServerError, "internal", "Something went wrong.")
}

// authFailure maps service errors to responses.
func (s *Server) authFailure(w http.ResponseWriter, r *http.Request, err error) {
	var fe *auth.FieldError
	var le *auth.LockedError
	switch {
	case errors.As(err, &fe):
		writeFieldError(w, fe.Field, fe.Code, fe.Message)
	case errors.As(err, &le):
		w.Header().Set("Retry-After", strconv.Itoa(int(le.RetryAfter/time.Second)+1))
		writeError(w, http.StatusTooManyRequests, "locked", "Too many failed attempts. Try again later or reset your password.")
	case errors.Is(err, auth.ErrInvalidCredentials):
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "Invalid credentials.")
	case errors.Is(err, auth.ErrInvalidToken):
		writeError(w, http.StatusBadRequest, "invalid_token", "This link is invalid or has expired.")
	case errors.Is(err, auth.ErrInviteRequired):
		writeError(w, http.StatusForbidden, "invite_required", "Registration is invite-only. Open a valid invite link to create an account.")
	case errors.Is(err, auth.ErrRegistrationClosed):
		writeError(w, http.StatusForbidden, "registration_closed", "New account registration is disabled on this server.")
	case errors.Is(err, auth.ErrPasskeyFailed):
		writeError(w, http.StatusBadRequest, "passkey_failed", "The passkey could not be verified.")
	case errors.Is(err, auth.ErrLastSignInMethod):
		writeError(w, http.StatusConflict, "last_sign_in_method", "Add a password or another passkey before removing this one.")
	case errors.Is(err, auth.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Not found.")
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		writeError(w, http.StatusServiceUnavailable, "busy", "Server is busy. Try again in a moment.")
	default:
		s.internal(w, r, err)
	}
}

// meResponse is the signed-in user's own account.
type meResponse struct {
	ID              string  `json:"id"`
	Username        string  `json:"username"`
	Email           *string `json:"email"`
	Name            string  `json:"name"`
	DefaultCurrency string  `json:"default_currency"`
	HasPassword     bool    `json:"has_password"`
	CreatedAt       int64   `json:"created_at"`
	// PaymentInfo is shown to members of the account's groups next to
	// settlement suggestions.
	PaymentInfo []groups.PaymentHandle `json:"payment_info"`
	// AppInviteUsed is true on registration responses when an account-level
	// invite token was redeemed (so the client lands on Groups rather than
	// returning to the now-consumed invite link).
	AppInviteUsed bool `json:"app_invite_used,omitempty"`
}

func toMe(u dbq.User) meResponse {
	m := meResponse{
		ID: u.ID, Username: u.Username, Name: u.Name, DefaultCurrency: u.DefaultCurrency,
		HasPassword: u.PasswordHash.Valid, CreatedAt: u.CreatedAt,
		PaymentInfo: groups.ParsePaymentInfo(u.PaymentInfoJson),
	}
	if u.Email.Valid {
		e := u.Email.String
		m.Email = &e
	}
	return m
}

// startSession rotates the session: any session the browser already had is
// ended, and a new token is issued.
func (s *Server) startSession(w http.ResponseWriter, r *http.Request, u dbq.User) {
	s.startSessionResponse(w, r, toMe(u))
}

func (s *Server) startSessionResponse(w http.ResponseWriter, r *http.Request, resp meResponse) {
	if old := s.sessionToken(r); old != "" {
		if sess, _, _, err := s.auth.Authenticate(r.Context(), old); err == nil {
			_ = s.auth.Logout(r.Context(), sess.ID)
		}
	}
	token, err := s.auth.CreateSession(r.Context(), resp.ID, r.UserAgent())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	s.setSessionCookie(w, token)
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleAuthConfig(w http.ResponseWriter, r *http.Request) {
	mode, err := s.auth.EffectiveRegistrationMode(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"registration_mode": mode,
		"invite_only":       mode == config.RegistrationInviteOnly,
	})
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Username        string `json:"username"`
		Password        string `json:"password"`
		Email           string `json:"email"`
		Name            string `json:"name"`
		DefaultCurrency string `json:"default_currency"`
		InviteToken     string `json:"invite_token"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	u, appInviteUsed, err := s.auth.Register(r.Context(), auth.RegisterInput{
		Username: in.Username, Password: in.Password, Email: in.Email,
		Name: in.Name, DefaultCurrency: in.DefaultCurrency, InviteToken: in.InviteToken,
	})
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	resp := toMe(u)
	resp.AppInviteUsed = appInviteUsed
	s.startSessionResponse(w, r, resp)
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Identifier string `json:"identifier"`
		Password   string `json:"password"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	u, err := s.auth.Login(r.Context(), in.Identifier, in.Password)
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	s.startSession(w, r, u)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if tok := s.sessionToken(r); tok != "" {
		if sess, _, _, err := s.auth.Authenticate(r.Context(), tok); err == nil {
			if err := s.auth.Logout(r.Context(), sess.ID); err != nil {
				s.internal(w, r, err)
				return
			}
		}
	}
	s.clearCookie(w, s.sessionCookieName(), "/")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleLogoutAll(w http.ResponseWriter, r *http.Request) {
	if err := s.auth.LogoutAll(r.Context(), current(r).user.ID); err != nil {
		s.internal(w, r, err)
		return
	}
	s.clearCookie(w, s.sessionCookieName(), "/")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, toMe(current(r).user))
}

func (s *Server) handleUpdateMe(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name            string `json:"name"`
		DefaultCurrency string `json:"default_currency"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	u, err := s.auth.UpdateProfile(r.Context(), current(r).user.ID, in.Name, in.DefaultCurrency)
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, toMe(u))
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	si := current(r)
	if err := s.auth.ChangePassword(r.Context(), si.user, si.session.ID, in.CurrentPassword, in.NewPassword); err != nil {
		s.authFailure(w, r, err)
		return
	}
	// Rotate the current session too.
	if err := s.auth.Logout(r.Context(), si.session.ID); err != nil {
		s.internal(w, r, err)
		return
	}
	token, err := s.auth.CreateSession(r.Context(), si.user.ID, r.UserAgent())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	s.setSessionCookie(w, token)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMagicLinkRequest(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email string `json:"email"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	s.auth.RequestEmailLink(in.Email, auth.PurposeLogin)
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "sent_if_account_exists"})
}

func (s *Server) handleMagicLinkVerify(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Token string `json:"token"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	u, err := s.auth.ConsumeMagicLink(r.Context(), in.Token)
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	s.startSession(w, r, u)
}

func (s *Server) handleResetRequest(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email string `json:"email"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	s.auth.RequestEmailLink(in.Email, auth.PurposeReset)
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "sent_if_account_exists"})
}

func (s *Server) handleResetConfirm(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Token    string `json:"token"`
		Password string `json:"password"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	u, err := s.auth.ResetPassword(r.Context(), in.Token, in.Password)
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	s.startSession(w, r, u)
}

func (s *Server) setCeremonyCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name: ceremonyCookie, Value: token, Path: "/api/auth/passkeys",
		MaxAge: 300, HttpOnly: true, Secure: s.cfg.CookieSecure(), SameSite: http.SameSiteStrictMode,
	})
}

func (s *Server) ceremonyToken(w http.ResponseWriter, r *http.Request) string {
	c, err := r.Cookie(ceremonyCookie)
	s.clearCookie(w, ceremonyCookie, "/api/auth/passkeys")
	if err != nil {
		return ""
	}
	return c.Value
}

func (s *Server) handlePasskeyLoginBegin(w http.ResponseWriter, r *http.Request) {
	opts, token, err := s.auth.BeginPasskeyLogin(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	s.setCeremonyCookie(w, token)
	writeJSON(w, http.StatusOK, opts)
}

func (s *Server) handlePasskeyLoginFinish(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	u, err := s.auth.FinishPasskeyLogin(r.Context(), s.ceremonyToken(w, r), r)
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	s.startSession(w, r, u)
}

type passkeyResponse struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	CreatedAt  int64  `json:"created_at"`
	LastUsedAt *int64 `json:"last_used_at"`
}

func toPasskey(p dbq.Passkey) passkeyResponse {
	out := passkeyResponse{ID: p.ID, Name: p.Name, CreatedAt: p.CreatedAt}
	if p.LastUsedAt.Valid {
		v := p.LastUsedAt.Int64
		out.LastUsedAt = &v
	}
	return out
}

func (s *Server) handlePasskeyList(w http.ResponseWriter, r *http.Request) {
	rows, err := s.auth.ListPasskeys(r.Context(), current(r).user.ID)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	out := make([]passkeyResponse, len(rows))
	for i, p := range rows {
		out[i] = toPasskey(p)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handlePasskeyRegisterBegin(w http.ResponseWriter, r *http.Request) {
	opts, token, err := s.auth.BeginPasskeyRegistration(r.Context(), current(r).user)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	s.setCeremonyCookie(w, token)
	writeJSON(w, http.StatusOK, opts)
}

func (s *Server) handlePasskeyRegisterFinish(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	p, err := s.auth.FinishPasskeyRegistration(r.Context(), current(r).user, s.ceremonyToken(w, r), r.URL.Query().Get("name"), r)
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, toPasskey(p))
}

func (s *Server) handlePasskeyDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.auth.DeletePasskey(r.Context(), current(r).user, chi.URLParam(r, "id")); err != nil {
		s.authFailure(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleCreateAppInvite(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email string `json:"email"`
	}
	if r.ContentLength != 0 {
		if decodeJSON(w, r, &in) != nil {
			return
		}
	}
	user := current(r).user
	if strings.TrimSpace(in.Email) != "" {
		// Shares the per-account 20/day invite email cap with group invites.
		if ok, _ := s.inviteMailLimiter.allow(user.ID); !ok {
			writeError(w, http.StatusTooManyRequests, "rate_limited", "You've sent a lot of email invites today. Share the link instead.")
			return
		}
	}
	out, err := s.auth.CreateAppInvite(r.Context(), user, in.Email)
	if err != nil {
		s.authFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleListAppInvites(w http.ResponseWriter, r *http.Request) {
	out, err := s.auth.ListAppInvites(r.Context(), current(r).user.ID)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRevokeAppInvite(w http.ResponseWriter, r *http.Request) {
	if err := s.auth.RevokeAppInvite(r.Context(), current(r).user.ID, chi.URLParam(r, "inviteID")); err != nil {
		s.authFailure(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
