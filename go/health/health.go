// Package health answers GET /health/live and GET /health/ready as spec/health.md says: checks in parallel with a
// timeout, the application/health+json body, 200 or 503.
package health

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"sync"
	"time"
)

// Status is pass, warn or fail.
type Status string

const (
	Pass Status = "pass"
	Warn Status = "warn"
	Fail Status = "fail"
)

// Check reports a dependency's status; an error (or running past the timeout) is fail.
type Check struct {
	Name  string
	Check func(ctx context.Context) (Status, error)
}

// Result is one check's outcome.
type Result struct {
	Name     string
	Status   Status
	Duration time.Duration
}

// Overall is fail when any failed, else warn when any warned, else pass (also with no checks).
func Overall(statuses ...Status) Status {
	out := Pass
	for _, s := range statuses {
		if s == Fail {
			return Fail
		}
		if s == Warn {
			out = Warn
		}
	}
	return out
}

// HTTPStatus is 503 for fail, 200 otherwise.
func HTTPStatus(s Status) int {
	if s == Fail {
		return http.StatusServiceUnavailable
	}
	return http.StatusOK
}

// Entry is one check in the answer.
type Entry struct {
	Status        Status `json:"status"`
	ObservedValue int64  `json:"observedValue"`
	ObservedUnit  string `json:"observedUnit"`
}

// Answer is the body of a health answer.
type Answer struct {
	Status Status             `json:"status"`
	Checks map[string][]Entry `json:"checks"`
}

// Body is the answer: the overall status and each check's status and whole milliseconds (halves away from zero).
func Body(results []Result) Answer {
	checks := map[string][]Entry{}
	statuses := make([]Status, len(results))
	for i, r := range results {
		statuses[i] = r.Status
		ms := math.Round(float64(r.Duration) / float64(time.Millisecond))
		checks[r.Name] = []Entry{{r.Status, int64(ms), "ms"}}
	}
	return Answer{Overall(statuses...), checks}
}

// Health serves the two endpoints.
type Health struct {
	Checks  []Check
	Timeout time.Duration // per check; default 5 s
	Logger  *slog.Logger
}

// Run runs every check in parallel.
func (h *Health) Run(ctx context.Context) []Result {
	timeout := h.Timeout
	if timeout == 0 {
		timeout = 5 * time.Second
	}
	logger := h.Logger
	if logger == nil {
		logger = slog.Default()
	}
	results := make([]Result, len(h.Checks))
	var wg sync.WaitGroup
	for i, c := range h.Checks {
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(ctx, timeout)
			defer cancel()
			start := time.Now()
			done := make(chan Result, 1)
			go func() {
				defer func() {
					if p := recover(); p != nil {
						logger.ErrorContext(ctx, "health check panicked", "check", c.Name, "panic", fmt.Sprint(p))
						done <- Result{Name: c.Name, Status: Fail}
					}
				}()
				s, err := c.Check(ctx)
				if err != nil {
					logger.ErrorContext(ctx, "health check failed", "check", c.Name, "error", err)
					s = Fail
				}
				done <- Result{Name: c.Name, Status: s}
			}()
			select {
			case r := <-done:
				results[i] = r
			case <-ctx.Done():
				logger.ErrorContext(ctx, "health check timed out", "check", c.Name, "timeout", timeout)
				results[i] = Result{Name: c.Name, Status: Fail}
			}
			results[i].Duration = time.Since(start)
		})
	}
	wg.Wait()
	return results
}

func write(w http.ResponseWriter, results []Result) {
	body := Body(results)
	w.Header().Set("Content-Type", "application/health+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(HTTPStatus(body.Status))
	_ = json.NewEncoder(w).Encode(body)
}

// Register adds GET /health/live and GET /health/ready to the mux; anonymous.
func (h *Health) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /health/live", func(w http.ResponseWriter, _ *http.Request) { write(w, nil) })
	mux.HandleFunc("GET /health/ready", func(w http.ResponseWriter, r *http.Request) { write(w, h.Run(r.Context())) })
}
