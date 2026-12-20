// Package idempotency makes POST and PATCH safe to retry with Idempotency-Key as spec/headers.md ("Idempotency")
// says: keys scoped to the caller, a request fingerprint, an atomic claim, kept 2xx and 4xx answers replayed with
// Idempotent-Replayed. Records are kept in the cache in the shape of .NET and Node.
package idempotency

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"github.com/leonardopottmayer/tars/go/web"
)

// The headers.
const (
	KeyHeader      = "Idempotency-Key"
	ReplayedHeader = "Idempotent-Replayed"
	MaxKeyLength   = 255
)

// ParseKey reads the header: quotes optional, spaces dropped; ok is false for an empty key or one over 255
// characters.
func ParseKey(header string) (string, bool) {
	key := strings.TrimSpace(header)
	if len(key) >= 2 && key[0] == '"' && key[len(key)-1] == '"' {
		key = key[1 : len(key)-1]
	}
	n := len([]rune(key))
	return key, n > 0 && n <= MaxKeyLength
}

// Fingerprint is the lowercase hex SHA-256 of METHOD\ntarget\n and the body.
func Fingerprint(method, target string, body []byte) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\n%s\n", method, target)
	h.Write(body)
	return hex.EncodeToString(h.Sum(nil))
}

// StorageKey is idempotency:<tenant>:<subject>:<key>, - for a missing part.
func StorageKey(tenant, subject, key string) string {
	if tenant == "" {
		tenant = "-"
	}
	if subject == "" {
		subject = "-"
	}
	return "idempotency:" + tenant + ":" + subject + ":" + key
}

// IsKept: a 2xx or 4xx is kept; a 5xx or 429 releases the key.
func IsKept(status int) bool { return status < 500 && status != 429 }

// Response is a kept answer.
type Response struct {
	Status      int
	ContentType string
	Location    string
	Body        []byte
}

type record struct {
	Fingerprint string `json:"fingerprint"`
	Status      *int   `json:"status,omitempty"`
	ContentType string `json:"contentType,omitempty"`
	Location    string `json:"location,omitempty"`
	Body        []byte `json:"body,omitempty"`
}

// Store keeps the keys in a cache (Redis across instances).
type Store struct {
	Cache        *caching.Cache
	Retention    time.Duration // default 24 hours
	ClaimTimeout time.Duration // default 1 minute
}

// Request is what Begin decides on.
type Request struct {
	Method, Target string
	Body           []byte
	Header         *string // nil: not sent
	Required       bool
	Tenant         string
	Subject        string
}

// Decision: Run is false with Replay nil for a request without a key (run as usual). With Run, call Finish with the
// answer (nil for a failure) to keep it or release the key.
type Decision struct {
	Run    bool
	Replay *Response
	Finish func(ctx context.Context, r *Response) error
}

func refuse(t core.ErrorType, code, detail string) *core.Error {
	return &core.Error{Type: t, Code: code, Detail: detail}
}

var inProgress = refuse(core.Conflict, core.CodeIdempotencyInProgress, "A request with this Idempotency-Key is still running.")

// Begin claims the key, or answers what the key already holds.
func (s *Store) Begin(ctx context.Context, req Request) (Decision, error) {
	if req.Header == nil {
		if req.Required {
			return Decision{}, refuse(core.Validation, core.CodeIdempotencyKeyMissing, "This endpoint requires an Idempotency-Key header.")
		}
		return Decision{}, nil
	}
	key, ok := ParseKey(*req.Header)
	if !ok {
		return Decision{}, refuse(core.Validation, core.CodeIdempotencyKeyInvalid, fmt.Sprintf("The Idempotency-Key must have 1 to %d characters.", MaxKeyLength))
	}
	retention, claim := s.Retention, s.ClaimTimeout
	if retention == 0 {
		retention = 24 * time.Hour
	}
	if claim == 0 {
		claim = time.Minute
	}
	stored := StorageKey(req.Tenant, req.Subject, key)
	print := Fingerprint(req.Method, req.Target, req.Body)
	// A claim that expires between the two calls is taken again, once.
	for attempt := 0; ; attempt++ {
		claimed, err := s.Cache.SetIfAbsent(ctx, stored, record{Fingerprint: print}, claim)
		if err != nil {
			return Decision{}, err
		}
		if claimed {
			break
		}
		var r record
		found, err := s.Cache.Get(ctx, stored, &r)
		if err != nil {
			return Decision{}, err
		}
		switch {
		case !found && attempt == 0:
			continue
		case !found:
			return Decision{}, inProgress
		case r.Fingerprint != print:
			return Decision{}, refuse(core.Business, core.CodeIdempotencyKeyReused, "This Idempotency-Key was used for another request.")
		case r.Status == nil:
			return Decision{}, inProgress
		}
		return Decision{Replay: &Response{Status: *r.Status, ContentType: r.ContentType, Location: r.Location, Body: r.Body}}, nil
	}
	return Decision{Run: true, Finish: func(ctx context.Context, resp *Response) error {
		if resp == nil || !IsKept(resp.Status) {
			return s.Cache.Delete(ctx, stored)
		}
		status := resp.Status
		return s.Cache.Set(ctx, stored, record{print, &status, resp.ContentType, resp.Location, resp.Body}, retention)
	}}, nil
}

type recorder struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (r *recorder) Header() http.Header         { return r.header }
func (r *recorder) Write(b []byte) (int, error) { r.WriteHeader(200); return r.body.Write(b) }
func (r *recorder) WriteHeader(status int) {
	if r.status == 0 {
		r.status = status
	}
}

// Middleware honours Idempotency-Key on the routes it wraps; required makes the header mandatory. Mount it after
// usercontext and multitenancy, which scope the key. Errors are Problem Details written with o.
func (s *Store) Middleware(required bool, o web.Options) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, err := io.ReadAll(r.Body)
			if err != nil {
				o.WriteError(w, r, err)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			var header *string
			if v, ok := r.Header[http.CanonicalHeaderKey(KeyHeader)]; ok && len(v) > 0 {
				header = &v[0]
			}
			subject := ""
			if u := usercontext.From(r.Context()); u != nil {
				subject = u.ID
			}
			d, err := s.Begin(r.Context(), Request{Method: r.Method, Target: r.URL.RequestURI(), Body: body, Header: header,
				Required: required, Tenant: multitenancy.KeyOf(r.Context()), Subject: subject})
			switch {
			case err != nil:
				o.WriteError(w, r, err)
				return
			case d.Replay != nil:
				if d.Replay.ContentType != "" {
					w.Header().Set("Content-Type", d.Replay.ContentType)
				}
				if d.Replay.Location != "" {
					w.Header().Set("Location", d.Replay.Location)
				}
				w.Header().Set(ReplayedHeader, "true")
				w.Header().Set("Content-Length", strconv.Itoa(len(d.Replay.Body)))
				w.WriteHeader(d.Replay.Status)
				_, _ = w.Write(d.Replay.Body)
				return
			case !d.Run:
				next.ServeHTTP(w, r)
				return
			}
			rec := &recorder{header: w.Header()}
			defer func() {
				if p := recover(); p != nil {
					_ = d.Finish(context.WithoutCancel(r.Context()), nil)
					panic(p)
				}
			}()
			next.ServeHTTP(rec, r)
			if rec.status == 0 {
				rec.status = 200
			}
			_ = d.Finish(context.WithoutCancel(r.Context()), &Response{Status: rec.status, ContentType: rec.header.Get("Content-Type"),
				Location: rec.header.Get("Location"), Body: rec.body.Bytes()})
			w.WriteHeader(rec.status)
			_, _ = w.Write(rec.body.Bytes())
		})
	}
}
