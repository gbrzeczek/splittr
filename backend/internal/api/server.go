// Package api wires Splittr's HTTP routes, middleware and handlers.
package api

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/config"
)

// Server holds the dependencies of the HTTP handlers.
type Server struct {
	cfg  config.Config
	auth *auth.Service
	log  *slog.Logger
	// authLimiter: 10 requests / 15 min per IP per auth endpoint bucket.
	authLimiter *rateLimiter
}

// New builds the HTTP handler. web serves the PWA for non-API paths (may be nil).
func New(cfg config.Config, a *auth.Service, log *slog.Logger, web http.Handler) http.Handler {
	s := &Server{cfg: cfg, auth: a, log: log, authLimiter: newRateLimiter(10, 15*time.Minute)}

	r := chi.NewRouter()
	r.Use(recoverer(log), requestLog(log), securityHeaders(cfg.CookieSecure()), s.clientIP)

	r.Route("/api", func(r chi.Router) {
		r.Use(noStore, s.sameOrigin)
		r.Get("/health", func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		})

		r.Route("/auth", func(r chi.Router) {
			r.With(limit(s.authLimiter, "register")).Post("/register", s.handleRegister)
			r.With(limit(s.authLimiter, "login")).Post("/login", s.handleLogin)
			r.With(limit(s.authLimiter, "magic")).Post("/magic-link", s.handleMagicLinkRequest)
			r.With(limit(s.authLimiter, "magic-verify")).Post("/magic-link/verify", s.handleMagicLinkVerify)
			r.With(limit(s.authLimiter, "magic")).Post("/password-reset", s.handleResetRequest)
			r.With(limit(s.authLimiter, "magic-verify")).Post("/password-reset/confirm", s.handleResetConfirm)
			r.With(limit(s.authLimiter, "passkey-login")).Post("/passkeys/login/begin", s.handlePasskeyLoginBegin)
			r.With(limit(s.authLimiter, "passkey-login")).Post("/passkeys/login/finish", s.handlePasskeyLoginFinish)
			r.Post("/logout", s.handleLogout)

			r.Group(func(r chi.Router) {
				r.Use(s.requireSession)
				r.Post("/logout-all", s.handleLogoutAll)
				r.Post("/password", s.handleChangePassword)
				r.Get("/passkeys", s.handlePasskeyList)
				r.Post("/passkeys/register/begin", s.handlePasskeyRegisterBegin)
				r.Post("/passkeys/register/finish", s.handlePasskeyRegisterFinish)
				r.Delete("/passkeys/{id}", s.handlePasskeyDelete)
			})
		})

		r.Group(func(r chi.Router) {
			r.Use(s.requireSession)
			r.Get("/me", s.handleMe)
			r.Patch("/me", s.handleUpdateMe)
		})

		r.NotFound(func(w http.ResponseWriter, _ *http.Request) {
			writeError(w, http.StatusNotFound, "not_found", "No such endpoint.")
		})
		r.MethodNotAllowed(func(w http.ResponseWriter, _ *http.Request) {
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Method not allowed.")
		})
	})

	if web != nil {
		r.Handle("/*", web)
	}
	return r
}
