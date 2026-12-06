package api

import (
	"compress/gzip"
	"io"
	"net/http"
	"strings"
	"sync"
)

var gzipWriterPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

func isCompressibleType(ct string) bool {
	ct = strings.ToLower(strings.TrimSpace(strings.Split(ct, ";")[0]))
	if ct == "" {
		return false
	}
	if strings.HasPrefix(ct, "text/") && ct != "text/event-stream" {
		return true
	}
	switch ct {
	case "application/javascript",
		"application/json",
		"application/manifest+json",
		"application/wasm",
		"image/svg+xml":
		return true
	}
	return false
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz      *gzip.Writer
	decided bool
	useGzip bool
}

func (g *gzipResponseWriter) decide(status int, peek []byte) {
	if g.decided {
		return
	}
	g.decided = true
	h := g.ResponseWriter.Header()
	h.Add("Vary", "Accept-Encoding")
	// Partial content must stay byte-for-byte identical to the ranges in
	// Content-Range, so it is never re-encoded.
	if status == http.StatusNoContent || status == http.StatusNotModified || status == http.StatusPartialContent ||
		status < 200 || h.Get("Content-Encoding") != "" || h.Get("Content-Range") != "" {
		return
	}
	ct := h.Get("Content-Type")
	if ct == "" && len(peek) > 0 {
		ct = http.DetectContentType(peek)
		h.Set("Content-Type", ct)
	}
	if !isCompressibleType(ct) {
		return
	}
	h.Del("Content-Length")
	h.Set("Content-Encoding", "gzip")
	g.useGzip = true
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(g.ResponseWriter)
	g.gz = gz
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	g.decide(code, nil)
	g.ResponseWriter.WriteHeader(code)
}

func (g *gzipResponseWriter) Write(b []byte) (int, error) {
	if !g.decided {
		g.decide(http.StatusOK, b)
		g.ResponseWriter.WriteHeader(http.StatusOK)
	}
	if g.useGzip {
		return g.gz.Write(b)
	}
	return g.ResponseWriter.Write(b)
}

func (g *gzipResponseWriter) Flush() {
	if g.useGzip && g.gz != nil {
		_ = g.gz.Flush()
	}
	if f, ok := g.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter { return g.ResponseWriter }

func (g *gzipResponseWriter) Close() {
	if g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipWriterPool.Put(g.gz)
		g.gz = nil
	}
}

// compressResponse gzips compressible HTTP responses (JS, CSS, HTML, SVG, JSON)
// while skipping SSE streams, Range requests / partial responses, and
// already-compressed binaries (PNG, JPEG, WebP, WOFF2).
func compressResponse(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead ||
			!strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") ||
			r.Header.Get("Range") != "" ||
			r.URL.Path == "/api/events" {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponseWriter{ResponseWriter: w}
		defer gw.Close()
		next.ServeHTTP(gw, r)
	})
}
