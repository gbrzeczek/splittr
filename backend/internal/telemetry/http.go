package telemetry

import (
	"net/http"
	"slices"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"
)

var methods = []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}

// Request is what Server needs to know about a request.
type Request struct {
	// Route is the pattern that matched, never the path: that can hold a bearer token.
	Route string
	// Path is the path without tokens.
	Path     string
	ClientIP string
	Status   int
}

// Server traces requests and measures how long they take. describe is called after next.
// Streams stay open for hours and the health check comes every few seconds, so skip them.
func Server(next http.Handler, skip func(*http.Request) bool, wrap func(http.ResponseWriter) http.ResponseWriter, describe func(http.ResponseWriter, *http.Request) Request) http.Handler {
	tracer := otel.Tracer(scope)
	// The boundaries that the semantic conventions ask for.
	duration, err := otel.Meter(scope).Float64Histogram("http.server.request.duration", metric.WithUnit("s"),
		metric.WithDescription("Duration of HTTP server requests."),
		metric.WithExplicitBucketBoundaries(0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10))
	if err != nil {
		otel.Handle(err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if skip(r) {
			next.ServeHTTP(w, r)
			return
		}
		method := r.Method
		if !slices.Contains(methods, method) {
			method = "_OTHER"
		}
		start := time.Now()
		// A new trace: callers on the internet don't get to choose its id.
		ctx, span := tracer.Start(r.Context(), method, trace.WithNewRoot(), trace.WithSpanKind(trace.SpanKindServer))
		defer span.End()
		r = r.WithContext(ctx)
		w = wrap(w)
		next.ServeHTTP(w, r)

		req := describe(w, r)
		attrs := []attribute.KeyValue{attribute.String("http.request.method", method), attribute.Int("http.response.status_code", req.Status)}
		if req.Route != "" {
			span.SetName(method + " " + req.Route)
			attrs = append(attrs, attribute.String("http.route", req.Route))
		}
		duration.Record(ctx, time.Since(start).Seconds(), metric.WithAttributes(attrs...))
		span.SetAttributes(attrs...)
		span.SetAttributes(
			attribute.String("url.path", req.Path),
			attribute.String("client.address", req.ClientIP),
			attribute.String("user_agent.original", r.UserAgent()),
		)
		if req.Status >= 500 {
			span.SetStatus(codes.Error, "")
		}
	})
}

// Client traces outgoing requests. It records the host only, because a Web Push address is
// itself a secret. Requests outside of a trace are not recorded.
func Client(next http.RoundTripper) http.RoundTripper {
	if next == nil {
		next = http.DefaultTransport
	}
	return roundTripper(func(r *http.Request) (*http.Response, error) {
		if !trace.SpanContextFromContext(r.Context()).IsValid() {
			return next.RoundTrip(r)
		}
		ctx, span := otel.Tracer(scope).Start(r.Context(), r.Method+" "+r.URL.Hostname(), trace.WithSpanKind(trace.SpanKindClient),
			trace.WithAttributes(attribute.String("http.request.method", r.Method), attribute.String("server.address", r.URL.Hostname())))
		defer span.End()
		res, err := next.RoundTrip(r.WithContext(ctx))
		if err != nil {
			// Not the error's text: it contains the address.
			span.SetStatus(codes.Error, "no response")
			return res, err
		}
		span.SetAttributes(attribute.Int("http.response.status_code", res.StatusCode))
		if res.StatusCode >= 400 {
			span.SetStatus(codes.Error, "")
		}
		return res, nil
	})
}

type roundTripper func(*http.Request) (*http.Response, error)

func (f roundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
