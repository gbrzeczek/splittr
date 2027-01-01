// Package api wires Splittr's HTTP routes, middleware and handlers.
package api

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/config"
	"github.com/gbrzeczek/splittr/backend/internal/groups"
	"github.com/gbrzeczek/splittr/backend/internal/ocr"
	"github.com/gbrzeczek/splittr/backend/internal/push"
)

// Server holds the dependencies of the HTTP handlers.
type Server struct {
	cfg    config.Config
	auth   *auth.Service
	groups *groups.Service
	push   *push.Dispatcher // nil or without keys = notifications off
	ocr    *ocr.Scanner     // nil or without binary = receipt scanning off
	ping   func(context.Context) error
	log    *slog.Logger
	router http.Handler
	hub    *hub
	// authLimiter: 10 requests / 15 min per IP per auth endpoint bucket.
	authLimiter *rateLimiter
	// linkLimiter: 60 requests / 15 min per IP for the public guest-view and
	// invite-link endpoints.
	linkLimiter *rateLimiter
	// inviteMailLimiter: 20 email invites / day per account.
	inviteMailLimiter *rateLimiter
	// ocrLimiter: 20 receipt scans / 15 min per account.
	ocrLimiter *rateLimiter
}

// ServeHTTP implements http.Handler.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.router.ServeHTTP(w, r) }

// CloseStreams ends open SSE streams so a graceful shutdown can finish.
func (s *Server) CloseStreams() { s.hub.close() }

// SetOCR attaches an on-demand native OCR scanner to the server.
func (s *Server) SetOCR(sc *ocr.Scanner) { s.ocr = sc }

// SetHealthPing attaches a database liveness check for GET /api/health.
func (s *Server) SetHealthPing(fn func(context.Context) error) { s.ping = fn }

// New builds the HTTP handler. web serves the PWA for non-API paths (may be
// nil); p delivers Web Push notifications (may be nil).
func New(cfg config.Config, a *auth.Service, g *groups.Service, p *push.Dispatcher, log *slog.Logger, web http.Handler) *Server {
	s := &Server{
		cfg: cfg, auth: a, groups: g, push: p, log: log, hub: newHub(),
		authLimiter:       newRateLimiter(10, 15*time.Minute),
		linkLimiter:       newRateLimiter(60, 15*time.Minute),
		inviteMailLimiter: newRateLimiter(20, 24*time.Hour),
		ocrLimiter:        newRateLimiter(20, 15*time.Minute),
	}
	g.Notify = s.notifyGroup
	g.NotifyUser = func(userID, groupID string, seq int64) {
		s.hub.publish([]string{userID}, nudge{GroupID: groupID, Seq: seq})
	}
	if p.Enabled() {
		g.Alert = p.Enqueue
	}

	r := chi.NewRouter()
	r.Use(s.clientIP, traced, recoverer(log), requestLog(log), compressResponse, securityHeaders(cfg.CookieSecure()))

	r.Route("/api", func(r chi.Router) {
		r.Use(noStore, s.sameOrigin)
		r.Get("/health", func(w http.ResponseWriter, r *http.Request) {
			if s.ping != nil {
				if err := s.ping(r.Context()); err != nil {
					writeError(w, http.StatusServiceUnavailable, "unavailable", "Database unavailable.")
					return
				}
			}
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		})

		r.Route("/auth", func(r chi.Router) {
			r.Get("/config", s.handleAuthConfig)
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
				r.With(limitUser(s.authLimiter, "password")).Post("/password", s.handleChangePassword)
				r.Get("/passkeys", s.handlePasskeyList)
				r.Post("/passkeys/register/begin", s.handlePasskeyRegisterBegin)
				r.Post("/passkeys/register/finish", s.handlePasskeyRegisterFinish)
				r.Delete("/passkeys/{id}", s.handlePasskeyDelete)
			})
		})

		// Public, token-bearing links: rate-limited per IP; tokens are
		// redacted from logs (logx.RedactURL).
		r.Route("/guest/{token}", func(r chi.Router) {
			r.Use(limit(s.linkLimiter, "guest"))
			r.Get("/", s.handleGuestView)
			r.Get("/photo", s.handleGuestPhoto)
		})
		r.Route("/invites/{token}", func(r chi.Router) {
			r.Use(limit(s.linkLimiter, "invite"))
			r.With(s.optionalSession).Get("/", s.handleInvitePreview)
			r.With(s.requireSession).Post("/accept", s.handleInviteAccept)
		})

		r.Group(func(r chi.Router) {
			r.Use(s.requireSession)
			r.Get("/me", s.handleMe)
			r.Patch("/me", s.handleUpdateMe)
			r.Put("/me/payment-info", s.handleSetPaymentInfo)
			r.Get("/me/invites", s.handleListAppInvites)
			r.Post("/me/invites", s.handleCreateAppInvite)
			r.Delete("/me/invites/{inviteID}", s.handleRevokeAppInvite)

			r.Get("/sync/pull", s.handlePull)
			r.Post("/sync/push", s.handlePush)
			r.Get("/events", s.handleEvents)

			r.Get("/push/config", s.handlePushConfig)
			r.Put("/push/subscription", s.handlePushSubscribe)
			r.Delete("/push/subscription", s.handlePushUnsubscribe)

			r.Get("/ocr/config", s.handleOCRConfig)

			// Group creation and edits go through /sync/push; these are the
			// online-only actions. Every handler checks active membership.
			r.Route("/groups/{groupID}", func(r chi.Router) {
				r.Get("/photo", s.handleGetPhoto)
				r.Put("/photo", s.handleSetPhoto)
				r.Delete("/photo", s.handleDeletePhoto)
				r.Get("/invites", s.handleListInvites)
				r.Post("/invites", s.handleCreateInvite)
				r.Delete("/invites/{inviteID}", s.handleRevokeInvite)
				r.Post("/guest-link", s.handleRotateGuestLink)
				r.Delete("/guest-link", s.handleRevokeGuestLink)
				r.Get("/activity", s.handleActivity)
				r.Put("/expenses/{expenseID}/attachments/{attachmentID}", s.handleUploadAttachment)
				r.Get("/attachments/{attachmentID}", s.handleGetAttachment)
				r.Post("/attachments/{attachmentID}/scan", s.handleOCRScanAttachment)
				r.Post("/ocr/scan", s.handleOCRScan)
			})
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
	s.router = r
	return s
}
