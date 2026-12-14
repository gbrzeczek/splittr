package api

import (
	"bytes"
	"io"
	"net/http"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

// publicRoutes are the endpoints that answer without a session (AGENTS.md
// §5). Everything else the router serves must refuse anonymous callers with
// 401. Adding a public endpoint means adding it here, with the reason.
var publicRoutes = map[string]string{
	"GET /api/health":                       "liveness check, no data",
	"GET /api/auth/config":                  "sign-up screen needs the registration mode",
	"POST /api/auth/register":               "sign-up",
	"POST /api/auth/login":                  "sign-in",
	"POST /api/auth/magic-link":             "sign-in by email",
	"POST /api/auth/magic-link/verify":      "sign-in by email",
	"POST /api/auth/password-reset":         "password reset",
	"POST /api/auth/password-reset/confirm": "password reset",
	"POST /api/auth/passkeys/login/begin":   "passkey sign-in",
	"POST /api/auth/passkeys/login/finish":  "passkey sign-in",
	"POST /api/auth/logout":                 "clears the cookie, works signed out",
	"GET /api/guest/{token}/":               "guest view, validated by the guest token",
	"GET /api/guest/{token}/photo":          "guest view, validated by the guest token",
	"GET /api/invites/{token}/":             "invite preview, validated by the invite token",
}

// TestEveryRouteIsAuthorized walks the real router, so a new endpoint is
// covered the moment it is added:
//   - anonymous callers get 401 everywhere except publicRoutes;
//   - under /api/groups/{groupID}, a signed-in stranger gets exactly the
//     response a group that doesn't exist gets (404), so group ids can't be
//     probed (SPEC §3.2);
//   - public token routes answer 404 for a made-up token.
func TestEveryRouteIsAuthorized(t *testing.T) {
	e := newEnv(t, opts{ocrBin: makeFakeOCRS(t)})
	alice, mallory, anon := e.client(), e.client(), e.client()
	alice.signup("alice")
	mallory.signup("mallory")
	g := alice.createGroup("Private")

	type route struct{ method, pattern string }
	var routes []route
	err := chi.Walk(e.srv.Config.Handler.(*Server).router.(chi.Routes), func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		routes = append(routes, route{method, pattern})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(routes) < 40 {
		t.Fatalf("walked only %d routes; is the router still a chi.Mux?", len(routes))
	}

	param := regexp.MustCompile(`\{(\w+)\}`)
	fill := func(pattern, groupID string) string {
		return param.ReplaceAllStringFunc(pattern, func(p string) string {
			if p == "{groupID}" {
				return groupID
			}
			return id7()
		})
	}
	// call sends what a well-behaved client would: an image to upload
	// endpoints and a JSON body to every other write.
	call := func(c *client, method, path string) resp {
		t.Helper()
		var body io.Reader
		contentType := ""
		switch {
		case method == http.MethodPut && strings.HasSuffix(path, "/photo"),
			strings.Contains(path, "/attachments/") && method == http.MethodPut,
			strings.HasSuffix(path, "/ocr/scan"):
			body, contentType = bytes.NewReader(jpegBytes), "image/jpeg"
		case method != http.MethodGet && method != http.MethodHead:
			body, contentType = strings.NewReader("{}"), "application/json"
		}
		req, _ := http.NewRequest(method, e.srv.URL+path, body)
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		req.Header.Set("Origin", e.cfg.Origin())
		res, err := c.http.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return resp{status: res.StatusCode, raw: raw}
	}

	seen := map[string]bool{}
	for _, r := range routes {
		key := r.method + " " + r.pattern
		seen[key] = true
		if strings.HasSuffix(r.pattern, "/*") {
			continue // the PWA's static files (nil in tests)
		}
		_, public := publicRoutes[key]

		res := call(anon, r.method, fill(r.pattern, g.id))
		switch {
		case !public && res.status != http.StatusUnauthorized:
			t.Errorf("%s: anonymous got %d, want 401 (or add it to publicRoutes with a reason): %s", key, res.status, res.raw)
		case public && strings.Contains(r.pattern, "{token}") && res.status != http.StatusNotFound:
			t.Errorf("%s: made-up token got %d, want 404: %s", key, res.status, res.raw)
		}

		if strings.HasPrefix(r.pattern, "/api/groups/{groupID}") {
			stranger := call(mallory, r.method, fill(r.pattern, g.id))
			missing := call(mallory, r.method, fill(r.pattern, id7()))
			if stranger.status != http.StatusNotFound || stranger.status != missing.status || !bytes.Equal(stranger.raw, missing.raw) {
				t.Errorf("%s: a stranger must get the same 404 as for a missing group:\n  real group:    %d %s\n  missing group: %d %s",
					key, stranger.status, stranger.raw, missing.status, missing.raw)
			}
		}
	}
	for key := range publicRoutes {
		if !seen[key] {
			t.Errorf("publicRoutes lists %q, which the router no longer serves", key)
		}
	}
}
