// Package requestcontext carries the correlation id and the trace id of a request on a context.Context, as
// spec/headers.md says: X-Correlation-ID, else the trace id, else a new id.
package requestcontext

import (
	"context"
	"net/http"
	"regexp"
	"strings"

	"github.com/google/uuid"
)

// CorrelationHeader ties logs together across services.
const CorrelationHeader = "X-Correlation-ID"

// Context is what a request carries through every call.
type Context struct {
	CorrelationID string // from X-Correlation-ID, else the trace id, else a new one
	TraceID       string // the W3C trace id from traceparent, else the one tracing started here
}

type key struct{}

// With returns ctx carrying c, after running the OnStart hook.
func With(ctx context.Context, c Context) context.Context {
	ctx = context.WithValue(ctx, key{}, c)
	if Hooks.OnStart != nil {
		Hooks.OnStart(ctx, c)
	}
	return ctx
}

// From is the context of the running request, and whether there is one.
func From(ctx context.Context) (Context, bool) {
	c, ok := ctx.Value(key{}).(Context)
	return c, ok
}

// CorrelationID is the current correlation id, or "" outside a request.
func CorrelationID(ctx context.Context) string {
	c, _ := From(ctx)
	return c.CorrelationID
}

// Hooks let tracing (the observability package) plug in without this package depending on it. Set them once at
// startup.
var Hooks struct {
	// TraceID is the current trace id, used when the request has no traceparent (a trace started here).
	TraceID func(ctx context.Context) string
	// OnStart runs as each context starts: tags the active span, for example.
	OnStart func(ctx context.Context, c Context)
}

// version-traceid-parentid-flags; an all-zero trace id is invalid.
var traceparent = regexp.MustCompile(`^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$`)

// FromHeaders reads the context from request headers (or gRPC metadata, through get).
func FromHeaders(ctx context.Context, get func(name string) string) Context {
	var traceID string
	if m := traceparent.FindStringSubmatch(strings.TrimSpace(get("traceparent"))); m != nil && strings.Trim(m[1], "0") != "" {
		traceID = m[1]
	}
	if traceID == "" && Hooks.TraceID != nil {
		traceID = Hooks.TraceID(ctx)
	}
	correlation := strings.TrimSpace(get(CorrelationHeader))
	if correlation == "" {
		correlation = traceID
	}
	if correlation == "" {
		correlation = uuid.NewString()
	}
	return Context{CorrelationID: correlation, TraceID: traceID}
}

// Middleware runs each request inside its context and echoes the correlation id on the response.
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c := FromHeaders(r.Context(), r.Header.Get)
		w.Header().Set(CorrelationHeader, c.CorrelationID)
		next.ServeHTTP(w, r.WithContext(With(r.Context(), c)))
	})
}

// Transport sends the current correlation id on every outgoing request.
type Transport struct{ Base http.RoundTripper }

func (t Transport) RoundTrip(r *http.Request) (*http.Response, error) {
	base := t.Base
	if base == nil {
		base = http.DefaultTransport
	}
	if id := CorrelationID(r.Context()); id != "" && r.Header.Get(CorrelationHeader) == "" {
		r = r.Clone(r.Context())
		r.Header.Set(CorrelationHeader, id)
	}
	return base.RoundTrip(r)
}
