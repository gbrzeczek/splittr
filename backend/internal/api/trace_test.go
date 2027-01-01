package api

import (
	"net/http"
	"strings"
	"testing"

	"go.opentelemetry.io/otel"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

// Requests become traces named after their route, with their queries as steps, and the bearer
// tokens in paths and queries stay out of them.
func TestTraces(t *testing.T) {
	before, rec := otel.GetTracerProvider(), tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	t.Cleanup(func() { otel.SetTracerProvider(before) })
	e := newEnv(t, opts{ipHeader: "CF-Connecting-IP"})

	for _, path := range []string{"/api/guest/SECRET?token=SECRET", "/api/invites/SECRET", "/api/health", "/", "/api/nope"} {
		req, _ := http.NewRequest(http.MethodGet, e.srv.URL+path, http.NoBody)
		req.Header.Set("CF-Connecting-IP", "203.0.113.5")
		// Ignored: a visitor must not choose the trace.
		req.Header.Set("Traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
	}

	requests, queries := map[string]string{}, 0
	for _, s := range rec.Ended() {
		if s.SpanContext().TraceID().String() == "0af7651916cd43dd8448eb211c80319c" {
			t.Error("took over the caller's trace id")
		}
		attrs := ""
		for _, a := range s.Attributes() {
			attrs += string(a.Key) + "=" + a.Value.String() + " "
		}
		if strings.Contains(s.Name()+attrs, "SECRET") {
			t.Errorf("token in span %q: %s", s.Name(), attrs)
		}
		if s.Parent().IsValid() {
			queries++
			continue
		}
		requests[s.Name()] = attrs
	}
	guest := requests["GET /api/guest/{token}"]
	for _, want := range []string{"url.path=/api/guest/[redacted]", "client.address=203.0.113.5", "http.response.status_code=404"} {
		if !strings.Contains(guest, want) {
			t.Errorf("guest request has no %s: %q", want, guest)
		}
	}
	if _, ok := requests["GET"]; !ok {
		t.Error("a path without a route is not named after its method")
	}
	if len(requests) != 3 || queries == 0 {
		t.Errorf("%d requests, %d queries: %v", len(requests), queries, requests)
	}
}
