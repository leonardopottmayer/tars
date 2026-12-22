package observability_test

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/leonardopottmayer/tars/go/observability"
	"github.com/leonardopottmayer/tars/go/requestcontext"
	"go.opentelemetry.io/otel"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

func TestServerSpanAndLogs(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	observability.Hook()
	var logs bytes.Buffer
	logger := slog.New(observability.CorrelationHandler{Handler: slog.NewJSONHandler(&logs, nil)})
	var seen requestcontext.Context
	h := observability.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, _ = requestcontext.From(r.Context())
		logger.InfoContext(r.Context(), "hello")
	}), "test")
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil))

	spans := rec.Ended()
	if len(spans) != 1 {
		t.Fatal(len(spans))
	}
	traceID := spans[0].SpanContext().TraceID().String()
	if seen.TraceID != traceID || seen.CorrelationID != traceID {
		t.Fatalf("%+v vs %s", seen, traceID)
	}
	found := false
	for _, a := range spans[0].Attributes() {
		if string(a.Key) == observability.CorrelationAttribute && a.Value.AsString() == traceID {
			found = true
		}
	}
	if !found || !strings.Contains(logs.String(), `"tars.correlation_id":"`+traceID+`"`) {
		t.Fatal(spans[0].Attributes(), logs.String())
	}
}

func TestMaskBotToken(t *testing.T) {
	if got := observability.MaskBotToken("/bot123:abc/sendMessage"); got != "/bot***/sendMessage" {
		t.Fatal(got)
	}
	if got := observability.MaskBotToken("/file/bot123:abc/x.ogg"); got != "/file/bot***/x.ogg" {
		t.Fatal(got)
	}
}
