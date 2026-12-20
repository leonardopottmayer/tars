// Package web answers HTTP as spec/http-responses.md says: errors as Problem Details (RFC 9457) with Tars codes,
// success bodies without an envelope (the envelope is an option), JSON conventions and pagination headers. Everything
// is net/http: handlers and middleware work with the standard mux, chi, gorilla and any router built on net/http.
package web

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strconv"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/requestcontext"
)

// Options shape the error bodies and the envelope.
type Options struct {
	IncludeTraceID bool                      // put the request's trace id in error bodies and envelopes (off, as in .NET)
	Details        map[core.ErrorType]string // replaces the default detail per error type
	Logger         *slog.Logger              // where unexpected errors are logged; default slog.Default()
}

func (o Options) problemOptions(r *http.Request) core.ProblemOptions {
	p := core.ProblemOptions{Instance: r.URL.Path, Details: o.Details}
	if o.IncludeTraceID {
		c, _ := requestcontext.From(r.Context())
		p.TraceID = c.TraceID
	}
	return p
}

// StatusError is an error that carries the HTTP status a library raised it with (a malformed body, a body too large):
// it is answered with the code of that status.
type StatusError interface {
	error
	StatusCode() int
}

// ProblemForError is the Problem Details answering err: an *core.Error keeps its type, code and detail; a
// StatusError with a 4xx status gets that status; anything else is a 500 that reveals nothing.
func (o Options) ProblemForError(r *http.Request, err error) core.Problem {
	var se StatusError
	if _, ok := core.AsError(err); !ok && errors.As(err, &se) && se.StatusCode() >= 400 && se.StatusCode() < 500 {
		return core.ProblemForStatus(se.StatusCode(), "", o.problemOptions(r))
	}
	return core.ProblemFor(err, o.problemOptions(r))
}

// WriteProblem writes p as application/problem+json with its status.
func WriteProblem(w http.ResponseWriter, p core.Problem) {
	w.Header().Set("Content-Type", core.ProblemContentType)
	w.WriteHeader(p.Status)
	_ = json.NewEncoder(w).Encode(p)
}

// WriteError answers err as Problem Details, logging it when it is unexpected.
func (o Options) WriteError(w http.ResponseWriter, r *http.Request, err error) {
	p := o.ProblemForError(r, err)
	if p.Status >= 500 {
		logger := o.Logger
		if logger == nil {
			logger = slog.Default()
		}
		logger.ErrorContext(r.Context(), "unhandled error", "error", err, "path", r.URL.Path,
			"tars.correlation_id", requestcontext.CorrelationID(r.Context()))
	}
	WriteProblem(w, p)
}

// WriteStatus answers a status the framework produces by itself (no route, method not allowed) as Problem Details.
func (o Options) WriteStatus(w http.ResponseWriter, r *http.Request, status int) {
	WriteProblem(w, core.ProblemForStatus(status, "", o.problemOptions(r)))
}

// HandlerFunc is a handler that returns its failure instead of writing it.
type HandlerFunc func(w http.ResponseWriter, r *http.Request) error

// Handle adapts h: a returned error is answered as Problem Details.
func (o Options) Handle(h HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := h(w, r); err != nil {
			o.WriteError(w, r, err)
		}
	})
}

// Handle is Options{}.Handle.
func Handle(h HandlerFunc) http.Handler { return Options{}.Handle(h) }

// Recover answers a panic as a 500 Problem Details (a panic with an error that is an *core.Error keeps its status),
// instead of dropping the connection. http.ErrAbortHandler is let through.
func (o Options) Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			v := recover()
			if v == nil {
				return
			}
			if v == http.ErrAbortHandler {
				panic(v)
			}
			err, ok := v.(error)
			if !ok {
				err = fmt.Errorf("panic: %v", v)
			}
			o.WriteError(w, r, err)
		}()
		next.ServeHTTP(w, r)
	})
}

// Mux answers what mux has no route for (404) or no method for (405, keeping Allow) as Problem Details, instead of
// the mux's plain text.
func (o Options) Mux(mux *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h, pattern := mux.Handler(r)
		if pattern != "" {
			mux.ServeHTTP(w, r)
			return
		}
		probe := &statusProbe{header: http.Header{}}
		h.ServeHTTP(probe, r)
		if probe.status < 400 { // a redirect (trailing slash, cleaned path)
			for k, v := range probe.header {
				w.Header()[k] = v
			}
			w.WriteHeader(probe.status)
			return
		}
		if allow := probe.header.Get("Allow"); allow != "" {
			w.Header().Set("Allow", allow)
		}
		o.WriteStatus(w, r, probe.status)
	})
}

type statusProbe struct {
	header http.Header
	status int
}

func (p *statusProbe) Header() http.Header { return p.header }
func (p *statusProbe) Write(b []byte) (int, error) {
	if p.status == 0 {
		p.status = 200
	}
	return len(b), nil
}
func (p *statusProbe) WriteHeader(s int) {
	if p.status == 0 {
		p.status = s
	}
}

// JSON writes v as application/json with status.
func JSON(w http.ResponseWriter, status int, v any) error {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	return json.NewEncoder(w).Encode(v)
}

// Validatable is a request body that checks itself after decoding; it returns the field errors (nil when valid).
type Validatable interface {
	Validate() []core.FieldError
}

// MaxBodyBytes is the largest body Decode reads.
var MaxBodyBytes int64 = 1 << 20

// Decode reads the JSON body into v. A malformed body, a value of the wrong type or a failed Validate is a
// validation error (400) whose field errors point at the fields.
func Decode(r *http.Request, v any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, MaxBodyBytes))
	if err := dec.Decode(v); err != nil {
		var te *json.UnmarshalTypeError
		if errors.As(err, &te) && te.Field != "" {
			return core.NewValidation([]core.FieldError{{Pointer: pointerOf(te.Field), Detail: "The value has the wrong type."}}, "", "")
		}
		return core.NewValidation(nil, "", "The request body is not valid JSON.")
	}
	if val, ok := v.(Validatable); ok {
		if errs := val.Validate(); len(errs) > 0 {
			return core.NewValidation(errs, "", "")
		}
	}
	return nil
}

// pointerOf turns encoding/json's dotted field path (items.0.sku) into a JSON Pointer fragment.
func pointerOf(field string) string {
	var segs []any
	start := 0
	for i := 0; i <= len(field); i++ {
		if i == len(field) || field[i] == '.' {
			segs = append(segs, field[start:i])
			start = i + 1
		}
	}
	return core.Pointer(segs...)
}

// SetPagination writes the four X-Pagination-* headers of a list response. Browsers only show them to scripts listed
// in Access-Control-Expose-Headers.
func SetPagination(h http.Header, page, pageSize int, totalCount int64) {
	pages := int64(0)
	if pageSize > 0 {
		pages = int64(math.Ceil(float64(totalCount) / float64(pageSize)))
	}
	h.Set("X-Pagination-Page", strconv.Itoa(page))
	h.Set("X-Pagination-PageSize", strconv.Itoa(pageSize))
	h.Set("X-Pagination-TotalCount", strconv.FormatInt(totalCount, 10))
	h.Set("X-Pagination-TotalPages", strconv.FormatInt(pages, 10))
}

// Envelope is the optional success envelope, the same as .NET and Node: {success, data, traceId}. Errors are never
// wrapped.
type Envelope struct {
	Success bool   `json:"success"`
	Data    any    `json:"data"`
	TraceID string `json:"traceId,omitempty"`
}

// Enveloped wraps data in the envelope for r.
func (o Options) Enveloped(r *http.Request, data any) Envelope {
	e := Envelope{Success: true, Data: data}
	if o.IncludeTraceID {
		c, _ := requestcontext.From(r.Context())
		e.TraceID = c.TraceID
	}
	return e
}
