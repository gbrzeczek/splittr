package api

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/gbrzeczek/splittr/backend/internal/logx"
	"github.com/gbrzeczek/splittr/backend/internal/telemetry"
)

type ctxKey int

const (
	ctxClientIP ctxKey = iota
	ctxSession
)

// normalizeRateLimitIP masks IPv6 addresses to their /64 prefix so a single
// attacker cannot bypass per-IP rate limits by rotating interface IDs inside a
// residential /64 subnet. IPv4-mapped IPv6 addresses are unmapped to IPv4.
func normalizeRateLimitIP(raw string) string {
	addr, err := netip.ParseAddr(strings.TrimSpace(raw))
	if err != nil {
		return raw
	}
	addr = addr.WithZone("").Unmap()
	if addr.Is6() {
		return netip.PrefixFrom(addr, 64).Masked().String()
	}
	return addr.String()
}

// clientIP resolves the visitor's address. Behind Cloudflare Tunnel the
// configured header (CF-Connecting-IP) is trusted, because the container
// publishes no ports and is reachable only through the tunnel.
func (s *Server) clientIP(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip := ""
		if h := s.cfg.ClientIPHeader; h != "" {
			ip = strings.TrimSpace(strings.Split(r.Header.Get(h), ",")[0])
		}
		if ip == "" {
			host, _, err := net.SplitHostPort(r.RemoteAddr)
			if err != nil {
				host = r.RemoteAddr
			}
			ip = host
		}
		ip = normalizeRateLimitIP(ip)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxClientIP, ip)))
	})
}

func ipFrom(r *http.Request) string {
	ip, _ := r.Context().Value(ctxClientIP).(string)
	return ip
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// requestLog logs API requests with bearer tokens redacted from the URL.
// Static assets and the health check are only logged when they fail.
func requestLog(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			sw := &statusWriter{ResponseWriter: w}
			next.ServeHTTP(sw, r)
			// The health check comes every few seconds and would bury the rest.
			if (!strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api/health") && sw.status < 400 {
				return
			}
			log.InfoContext(r.Context(), "http",
				"method", r.Method,
				"path", logx.RedactURL(r.URL.Path, r.URL.RawQuery),
				"status", sw.status,
				"ms", time.Since(start).Milliseconds(),
			)
		})
	}
}

// traced records API requests, except the event stream and the health check.
func traced(next http.Handler) http.Handler {
	skip := func(r *http.Request) bool {
		return !strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api/events" || r.URL.Path == "/api/health"
	}
	wrap := func(w http.ResponseWriter) http.ResponseWriter { return &statusWriter{ResponseWriter: w} }
	return telemetry.Server(next, skip, wrap, func(w http.ResponseWriter, r *http.Request) telemetry.Request {
		req := telemetry.Request{Path: logx.RedactURL(r.URL.Path, ""), ClientIP: ipFrom(r), Status: http.StatusOK}
		if sw, ok := w.(*statusWriter); ok && sw.status != 0 {
			req.Status = sw.status
		}
		// A pattern that ends in a wildcard is a group of routes: none of them matched.
		if rc := chi.RouteContext(r.Context()); rc != nil && !strings.HasSuffix(rc.RoutePattern(), "*") {
			req.Route = rc.RoutePattern()
		}
		return req
	})
}

func recoverer(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if v := recover(); v != nil && v != http.ErrAbortHandler {
					log.ErrorContext(r.Context(), "panic", "value", v, "path", logx.RedactURL(r.URL.Path, ""), "stack", string(debug.Stack()))
					writeError(w, http.StatusInternalServerError, "internal", "Something went wrong.")
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}

// Inline script hash authorizes the theme-init snippet in frontend/index.html
// so theme and theme-color apply before first paint without an external
// parser-blocking request or 'unsafe-inline'.
const themeInitScriptHash = "'sha256-T/w8sxTpKpCaYTqv2AoR/X6G0a3ZodLC9iyFzvaXTiM='"

const contentSecurityPolicy = "default-src 'self'; script-src 'self' " + themeInitScriptHash + "; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; " +
	"object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

func securityHeaders(secure bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("Referrer-Policy", "same-origin")
			h.Set("X-Frame-Options", "DENY")
			h.Set("Content-Security-Policy", contentSecurityPolicy)
			h.Set("Permissions-Policy", "camera=(self), geolocation=(), microphone=()")
			if secure {
				h.Set("Strict-Transport-Security", "max-age=31536000")
			}
			next.ServeHTTP(w, r)
		})
	}
}

// sameOrigin rejects cross-site state-changing API requests (CSRF defence in
// depth on top of SameSite=Lax cookies): the Origin header, when present,
// must match the configured origin; otherwise Sec-Fetch-Site must not be
// cross-site. Requests with a body must be JSON (except the group photo
// upload, which must be an image).
func (s *Server) sameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			if o != s.cfg.Origin() {
				writeError(w, http.StatusForbidden, "bad_origin", "Cross-site request refused.")
				return
			}
		} else if site := r.Header.Get("Sec-Fetch-Site"); site == "cross-site" || site == "same-site" {
			writeError(w, http.StatusForbidden, "bad_origin", "Cross-site request refused.")
			return
		}
		if r.ContentLength != 0 && !isJSON(r) && !isPhotoUpload(r) {
			writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Send JSON.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

// limit applies a per-IP rate limit for a bucket of endpoints.
func limit(l *rateLimiter, bucket string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ok, retry := l.allow(bucket + "|" + ipFrom(r))
			if !ok {
				w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
				writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again in a few minutes.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// limitUser applies a per-account rate limit (must run after requireSession).
func limitUser(l *rateLimiter, bucket string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ok, retry := l.allow(bucket + "|u:" + current(r).user.ID)
			if !ok {
				w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
				writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Try again in a few minutes.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
