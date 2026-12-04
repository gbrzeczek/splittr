// Package web serves the built PWA (frontend/dist) as a single-page app.
package web

import (
	"errors"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// Handler serves files from fsys. Unknown paths fall back to index.html so
// client-side routes work; hashed assets are cached forever, while the
// shell, service worker and manifest are always revalidated.
func Handler(fsys fs.FS) http.Handler {
	files := http.FileServer(http.FS(fsys))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if p == "" {
			p = "index.html"
		}
		if st, err := fs.Stat(fsys, p); err != nil || st.IsDir() {
			if errors.Is(err, fs.ErrNotExist) && path.Ext(p) != "" {
				http.NotFound(w, r) // a missing asset, not a client route
				return
			}
			p = "index.html"
		}
		switch {
		case strings.HasPrefix(p, "assets/"):
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		default:
			w.Header().Set("Cache-Control", "no-cache")
		}
		r2 := r.Clone(r.Context())
		r2.URL.Path = "/" + p
		if p == "index.html" {
			r2.URL.Path = "/" // FileServer redirects /index.html to /
		}
		files.ServeHTTP(w, r2)
	})
}

// Placeholder is served when no frontend build is available (development
// with the Vite dev server, which proxies /api to this process).
func Placeholder() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("Splittr API is running. Open the Vite dev server (npm run dev in frontend/) for the app.\n"))
	})
}
