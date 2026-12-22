package webhooks

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/signatures"
)

// Source is where webhooks come from: Standard Webhooks keys (the default scheme) or RFC 9421 keys.
type Source struct {
	Scheme            Scheme // default StandardWebhooks
	Keys              []string
	EndpointID        string // v2a
	HTTPSignatureKeys signatures.KeyResolver
}

// DuplicateStore remembers the webhook ids already handled.
type DuplicateStore interface {
	Claim(ctx context.Context, source, webhookID string) (bool, error)
	Release(ctx context.Context, source, webhookID string) error
}

// CacheDuplicates keeps the ids in a cache for Retention (default 4 days, past the retry schedule).
type CacheDuplicates struct {
	Cache     *caching.Cache
	Retention time.Duration
}

func dupKey(source, id string) string { return "tars:webhooks:" + source + ":" + id }

func (c CacheDuplicates) Claim(ctx context.Context, source, id string) (bool, error) {
	r := c.Retention
	if r == 0 {
		r = 4 * 24 * time.Hour
	}
	return c.Cache.SetIfAbsent(ctx, dupKey(source, id), 1, r)
}

func (c CacheDuplicates) Release(ctx context.Context, source, id string) error {
	return c.Cache.Delete(ctx, dupKey(source, id))
}

// Receiver verifies webhooks from its sources and drops duplicates.
type Receiver struct {
	Sources    map[string]Source
	Duplicates DuplicateStore
	Standard   StandardVerifier
	HTTP       HTTPVerifier
}

// Begin verifies w from source and claims its id: duplicate is true when it was handled already; otherwise call
// finish with whether handling succeeded (a failure releases the id for the retry).
func (r Receiver) Begin(ctx context.Context, source string, w Incoming) (duplicate bool, finish func(succeeded bool), err error) {
	s, ok := r.Sources[source]
	if !ok {
		return false, nil, fmt.Errorf("webhooks: no source %q is configured", source)
	}
	if s.Scheme == HTTPSignatures {
		err = r.HTTP.Verify(ctx, w, s.HTTPSignatureKeys)
	} else {
		err = r.Standard.Verify(w, StandardKeys{Keys: s.Keys, EndpointID: s.EndpointID})
	}
	if err != nil {
		return false, nil, err
	}
	// Both schemes sign the webhook-id, so it is there once the signature verified.
	id, _ := header(w.Headers, HeaderID)
	claimed, err := r.Duplicates.Claim(ctx, source, id)
	if err != nil || !claimed {
		return err == nil, nil, err
	}
	return false, func(ok bool) {
		if !ok {
			_ = r.Duplicates.Release(context.WithoutCancel(ctx), source, id)
		}
	}, nil
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

// MaxBody is the largest webhook body Middleware reads.
const MaxBody = 1 << 20

// Middleware receives webhooks from source: it verifies, answers a duplicate 204 without calling next, and releases
// the id when next answers other than 2xx (or panics). next reads the body as usual. onError writes a rejection
// (web.Options.WriteError answers the 401 problem).
func (r Receiver) Middleware(source string, onError func(http.ResponseWriter, *http.Request, error)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, MaxBody))
			if err != nil {
				onError(w, req, err)
				return
			}
			req.Body = io.NopCloser(bytes.NewReader(body))
			scheme := "http"
			if req.TLS != nil {
				scheme = "https"
			}
			var hs []Header
			for k, vs := range req.Header {
				for _, v := range vs {
					hs = append(hs, Header{strings.ToLower(k), v})
				}
			}
			duplicate, finish, err := r.Begin(req.Context(), source, Incoming{Method: req.Method, URL: scheme + "://" + req.Host + req.URL.RequestURI(), Headers: hs, Body: body})
			if err != nil {
				onError(w, req, err)
				return
			}
			if duplicate {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			rec := &statusRecorder{ResponseWriter: w}
			ok := false
			defer func() { finish(ok) }()
			next.ServeHTTP(rec, req)
			status := rec.status
			if status == 0 {
				status = http.StatusOK
			}
			ok = status >= 200 && status <= 299
		})
	}
}
