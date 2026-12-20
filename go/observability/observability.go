// Package observability starts OpenTelemetry (traces, metrics and logs over OTLP) from the standard OTEL_* variables
// and ties it to requestcontext: a request without traceparent takes the trace id of its server span, and the
// correlation id goes on that span and on every log line as tars.correlation_id, the name .NET and Node use.
package observability

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"regexp"

	"github.com/leonardopottmayer/tars/go/requestcontext"
	"go.opentelemetry.io/contrib/bridges/otelslog"
	"go.opentelemetry.io/contrib/exporters/autoexport"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/log/global"
	"go.opentelemetry.io/otel/propagation"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
)

// CorrelationAttribute is the span attribute and log field holding the correlation id.
const CorrelationAttribute = "tars.correlation_id"

// Start sets the global tracer, meter and logger providers, exporting as the OTEL_* variables say
// (OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_TRACES_EXPORTER=none, ...), the W3C propagators, and the
// requestcontext hooks. Call the returned shutdown before exit to send what is buffered.
func Start(ctx context.Context) (shutdown func(context.Context) error, err error) {
	res, err := resource.New(ctx, resource.WithFromEnv(), resource.WithTelemetrySDK(), resource.WithHost())
	if err != nil {
		return nil, err
	}
	spans, err := autoexport.NewSpanExporter(ctx)
	if err != nil {
		return nil, err
	}
	reader, err := autoexport.NewMetricReader(ctx)
	if err != nil {
		return nil, err
	}
	logs, err := autoexport.NewLogExporter(ctx)
	if err != nil {
		return nil, err
	}
	tp := sdktrace.NewTracerProvider(sdktrace.WithResource(res), sdktrace.WithBatcher(spans))
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithResource(res), sdkmetric.WithReader(reader))
	lp := sdklog.NewLoggerProvider(sdklog.WithResource(res), sdklog.WithProcessor(sdklog.NewBatchProcessor(logs)))
	otel.SetTracerProvider(tp)
	otel.SetMeterProvider(mp)
	global.SetLoggerProvider(lp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}))
	Hook()
	return func(ctx context.Context) error {
		return errors.Join(tp.Shutdown(ctx), mp.Shutdown(ctx), lp.Shutdown(ctx))
	}, nil
}

// Hook sets the requestcontext hooks alone, for an application that configures OpenTelemetry itself.
func Hook() {
	requestcontext.Hooks.TraceID = func(ctx context.Context) string {
		if sc := trace.SpanContextFromContext(ctx); sc.IsValid() {
			return sc.TraceID().String()
		}
		return ""
	}
	requestcontext.Hooks.OnStart = func(ctx context.Context, c requestcontext.Context) {
		trace.SpanFromContext(ctx).SetAttributes(attribute.String(CorrelationAttribute, c.CorrelationID))
	}
}

// Handler is the HTTP server instrumentation followed by requestcontext.Middleware, in the order that lets the
// context see the server span: wrap the whole application with it.
func Handler(h http.Handler, operation string) http.Handler {
	return otelhttp.NewHandler(requestcontext.Middleware(h), operation)
}

// Transport instruments outgoing calls and sends the correlation id. A Telegram bot token in the path is masked in
// the client span's url.full and url.path.
func Transport(base http.RoundTripper) http.RoundTripper {
	return otelhttp.NewTransport(maskingTransport{requestcontext.Transport{Base: base}})
}

type maskingTransport struct{ next http.RoundTripper }

func (t maskingTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if masked := MaskBotToken(r.URL.Path); masked != r.URL.Path {
		u := *r.URL
		u.Path, u.RawPath = masked, ""
		trace.SpanFromContext(r.Context()).SetAttributes(attribute.String("url.full", u.String()), attribute.String("url.path", masked))
	}
	return t.next.RoundTrip(r)
}

var botToken = regexp.MustCompile(`^(/(?:file/)?bot)[^/]+/`)

// MaskBotToken masks a Telegram bot token in a URL path (/bot<token>/sendMessage → /bot***/sendMessage).
func MaskBotToken(path string) string { return botToken.ReplaceAllString(path, "${1}***/") }

// Logger is a slog logger that sends to OpenTelemetry (with the trace and span ids) and adds the correlation id of
// the context to every record.
func Logger(name string) *slog.Logger {
	return slog.New(CorrelationHandler{otelslog.NewHandler(name)})
}

// CorrelationHandler adds tars.correlation_id from the record's context to every record of the wrapped handler.
type CorrelationHandler struct{ slog.Handler }

func (h CorrelationHandler) Handle(ctx context.Context, r slog.Record) error {
	if id := requestcontext.CorrelationID(ctx); id != "" {
		r.AddAttrs(slog.String(CorrelationAttribute, id))
	}
	return h.Handler.Handle(ctx, r)
}

func (h CorrelationHandler) WithAttrs(a []slog.Attr) slog.Handler {
	return CorrelationHandler{h.Handler.WithAttrs(a)}
}
func (h CorrelationHandler) WithGroup(n string) slog.Handler {
	return CorrelationHandler{h.Handler.WithGroup(n)}
}
