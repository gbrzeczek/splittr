package telemetry

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/codes"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

func TestOffWithoutACollector(t *testing.T) {
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "")
	var out bytes.Buffer
	before := otel.GetTracerProvider()
	log, stop, err := Start(context.Background(), slog.NewTextHandler(&out, nil))
	if err != nil {
		t.Fatal(err)
	}
	log.Info("hello")
	if err := stop(context.Background()); err != nil || !strings.Contains(out.String(), "hello") {
		t.Errorf("err %v, out %q", err, out.String())
	}
	if otel.GetTracerProvider() != before {
		t.Error("a tracer was installed")
	}
}

// Logs, traces and metrics reach the Collector, and the entry also stays on stdout.
func TestDelivery(t *testing.T) {
	paths := make(chan string, 10)
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		paths <- r.URL.Path
	}))
	defer collector.Close()
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.URL)
	defer otel.SetTracerProvider(otel.GetTracerProvider())
	defer otel.SetMeterProvider(otel.GetMeterProvider())

	var out bytes.Buffer
	log, stop, err := Start(context.Background(), slog.NewTextHandler(&out, nil))
	if err != nil {
		t.Fatal(err)
	}
	h := Server(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { log.InfoContext(r.Context(), "hello") }),
		func(*http.Request) bool { return false }, func(w http.ResponseWriter) http.ResponseWriter { return w },
		func(http.ResponseWriter, *http.Request) Request { return Request{Status: 200} })
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", http.NoBody))
	if err := stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	close(paths)
	got := map[string]bool{}
	for p := range paths {
		got[p] = true
	}
	if !got["/v1/logs"] || !got["/v1/traces"] || !got["/v1/metrics"] || !strings.Contains(out.String(), "hello") {
		t.Errorf("sent %v, out %q", got, out.String())
	}
}

func recordSpans(t *testing.T) *tracetest.SpanRecorder {
	t.Helper()
	before, rec := otel.GetTracerProvider(), tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	t.Cleanup(func() { otel.SetTracerProvider(before) })
	return rec
}

// A Web Push address is a secret, in the span as well as in the error.
func TestClientHidesTheAddress(t *testing.T) {
	rec := recordSpans(t)
	ctx, root := otel.Tracer("test").Start(context.Background(), "root")
	client := http.Client{Transport: Client(roundTripper(func(r *http.Request) (*http.Response, error) {
		return nil, errors.New("dial " + r.URL.String())
	}))}
	for _, c := range []context.Context{ctx, context.Background()} {
		req, _ := http.NewRequestWithContext(c, http.MethodPost, "https://push.example.com/SECRET?k=SECRET", http.NoBody)
		if res, err := client.Do(req); err == nil {
			res.Body.Close()
			t.Fatal("no error")
		}
	}
	root.End()
	spans := rec.Ended()
	if len(spans) != 2 { // the second request had no trace
		t.Fatalf("%d spans", len(spans))
	}
	s := spans[0]
	if s.Name() != "POST push.example.com" || s.Status().Code != codes.Error || strings.Contains(s.Status().Description, "SECRET") {
		t.Errorf("%q %+v", s.Name(), s.Status())
	}
	for _, a := range s.Attributes() {
		if strings.Contains(a.Value.String(), "SECRET") {
			t.Errorf("%s = %s", a.Key, a.Value.String())
		}
	}
}

func TestQueryName(t *testing.T) {
	for query, want := range map[string]string{
		"-- name: GetUser :one\nSELECT 1": "GetUser", "  select 1": "SELECT", "": "query", "BEGIN IMMEDIATE": "BEGIN",
	} {
		if got := QueryName(query); got != want {
			t.Errorf("QueryName(%q) = %q, want %q", query, got, want)
		}
	}
}
