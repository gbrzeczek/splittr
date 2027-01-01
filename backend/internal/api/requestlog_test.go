package api

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRequestLogSkipsWhatIsDull(t *testing.T) {
	for _, c := range []struct {
		path   string
		status int
		logged bool
	}{
		{"/api/me", 200, true},
		{"/api/health", 200, false},
		{"/api/health", 503, true},
		{"/assets/app.js", 200, false},
		{"/assets/gone.js", 404, true},
	} {
		var out bytes.Buffer
		h := requestLog(slog.New(slog.NewTextHandler(&out, nil)))(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(c.status)
		}))
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, c.path, http.NoBody))
		if got := strings.Contains(out.String(), c.path); got != c.logged {
			t.Errorf("%s %d: logged %v, want %v", c.path, c.status, got, c.logged)
		}
	}
}
