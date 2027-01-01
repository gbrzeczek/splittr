// Package telemetry sends logs, traces and metrics to an OpenTelemetry Collector.
//
// It is off unless OTEL_EXPORTER_OTLP_ENDPOINT is set. The exporters read that and the other
// standard OTEL_* variables themselves.
package telemetry

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strings"
	"time"

	"go.opentelemetry.io/contrib/bridges/otelslog"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	"go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

const scope = "github.com/gbrzeczek/splittr/backend"

// Start installs the global tracer and meter and returns a logger that writes to out and,
// with a Collector, sends the same entries there. stop delivers what is still waiting.
func Start(ctx context.Context, out slog.Handler) (log *slog.Logger, stop func(context.Context) error, err error) {
	log = slog.New(out)
	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") == "" {
		return log, func(context.Context) error { return nil }, nil
	}
	// Problems with sending go to out only: sending them too would fail the same way.
	otel.SetErrorHandler(otel.ErrorHandlerFunc(func(err error) { log.Warn("telemetry not sent", "err", err) }))

	res, err := resource.New(ctx,
		resource.WithAttributes(attribute.String("service.name", "splittr")),
		resource.WithTelemetrySDK(),
		resource.WithFromEnv(), // last, so that OTEL_SERVICE_NAME wins
	)
	if err != nil {
		return nil, nil, err
	}
	logs, err := otlploghttp.New(ctx)
	if err != nil {
		return nil, nil, err
	}
	traces, err := otlptracehttp.New(ctx)
	if err != nil {
		return nil, nil, err
	}
	metrics, err := otlpmetrichttp.New(ctx)
	if err != nil {
		return nil, nil, err
	}

	lp := sdklog.NewLoggerProvider(sdklog.WithResource(res), sdklog.WithProcessor(sdklog.NewBatchProcessor(logs)))
	tp := sdktrace.NewTracerProvider(sdktrace.WithResource(res), sdktrace.WithBatcher(traces))
	mp := metric.NewMeterProvider(metric.WithResource(res), metric.WithReader(metric.NewPeriodicReader(metrics)))
	otel.SetTracerProvider(tp)
	otel.SetMeterProvider(mp)

	both := slog.NewMultiHandler(out, otelslog.NewHandler(scope, otelslog.WithLoggerProvider(lp)))
	stop = func(ctx context.Context) error {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return errors.Join(tp.Shutdown(ctx), mp.Shutdown(ctx), lp.Shutdown(ctx))
	}
	return slog.New(both), stop, nil
}

// Step adds a step to the current trace, until the returned function is called.
func Step(ctx context.Context, name string) (done func(error)) {
	_, span := otel.Tracer(scope).Start(ctx, name)
	return func(err error) {
		if err != nil {
			span.SetStatus(codes.Error, err.Error())
		}
		span.End()
	}
}

// QueryName is the name of a sqlc query ("-- name: GetUser :one"), or its first word.
func QueryName(query string) string {
	query = strings.TrimSpace(query)
	if rest, ok := strings.CutPrefix(query, "-- name: "); ok {
		name, _, _ := strings.Cut(rest, " ")
		return name
	}
	if words := strings.Fields(query); len(words) > 0 {
		return strings.ToUpper(words[0])
	}
	return "query"
}
