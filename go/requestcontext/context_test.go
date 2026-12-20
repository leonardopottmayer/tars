package requestcontext_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/leonardopottmayer/tars/go/requestcontext"
)

func TestFromHeaders(t *testing.T) {
	h := http.Header{}
	h.Set("traceparent", "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
	c := requestcontext.FromHeaders(context.Background(), h.Get)
	if c.CorrelationID != "4bf92f3577b34da6a3ce929d0e0e4736" || c.TraceID != c.CorrelationID {
		t.Fatalf("%+v", c)
	}
	h.Set(requestcontext.CorrelationHeader, " corr-1 ")
	if c := requestcontext.FromHeaders(context.Background(), h.Get); c.CorrelationID != "corr-1" {
		t.Fatalf("%+v", c)
	}
	h = http.Header{}
	h.Set("traceparent", "00-00000000000000000000000000000000-00f067aa0ba902b7-01")
	if c := requestcontext.FromHeaders(context.Background(), h.Get); c.TraceID != "" || len(c.CorrelationID) != 36 {
		t.Fatalf("%+v", c)
	}
}

func TestMiddleware(t *testing.T) {
	var seen string
	h := requestcontext.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = requestcontext.CorrelationID(r.Context())
	}))
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("X-Correlation-ID", "abc")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if seen != "abc" || rec.Header().Get("X-Correlation-ID") != "abc" {
		t.Fatal(seen, rec.Header())
	}
}
