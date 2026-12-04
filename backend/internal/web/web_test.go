package web

import (
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestSPAHandler(t *testing.T) {
	h := Handler(fstest.MapFS{
		"index.html":      {Data: []byte("<html>shell</html>")},
		"sw.js":           {Data: []byte("sw")},
		"assets/app-1.js": {Data: []byte("js")},
	})
	cases := []struct {
		path, body, cache string
		status            int
	}{
		{"/", "<html>shell</html>", "no-cache", 200},
		{"/groups/123", "<html>shell</html>", "no-cache", 200},
		{"/sw.js", "sw", "no-cache", 200},
		{"/assets/app-1.js", "js", "public, max-age=31536000, immutable", 200},
		{"/assets/missing.js", "", "", 404},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", c.path, nil))
		if rec.Code != c.status {
			t.Errorf("%s: status %d", c.path, rec.Code)
			continue
		}
		if c.status == 200 && (rec.Body.String() != c.body || rec.Header().Get("Cache-Control") != c.cache) {
			t.Errorf("%s: body %q cache %q", c.path, rec.Body.String(), rec.Header().Get("Cache-Control"))
		}
	}
}
