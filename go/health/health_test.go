package health_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/health"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
)

func TestConformance(t *testing.T) {
	var v struct {
		Outcomes []struct {
			Checks     []health.Status
			Status     health.Status
			HTTPStatus int `json:"httpStatus"`
		}
		Bodies []struct {
			Results []struct {
				Name       string
				Status     health.Status
				DurationMs float64
			}
			Body any
		}
	}
	conformance.Load(t, "health", &v)
	for _, c := range v.Outcomes {
		if s := health.Overall(c.Checks...); s != c.Status || health.HTTPStatus(s) != c.HTTPStatus {
			t.Errorf("%v: %s", c.Checks, s)
		}
	}
	for _, c := range v.Bodies {
		results := []health.Result{}
		for _, r := range c.Results {
			results = append(results, health.Result{Name: r.Name, Status: r.Status, Duration: time.Duration(r.DurationMs * float64(time.Millisecond))})
		}
		b, _ := json.Marshal(health.Body(results))
		var got any
		_ = json.Unmarshal(b, &got)
		if !reflect.DeepEqual(got, c.Body) {
			t.Errorf("%s", b)
		}
	}
}

func TestEndpoints(t *testing.T) {
	h := &health.Health{Timeout: 50 * time.Millisecond, Checks: []health.Check{
		{Name: "db", Check: func(context.Context) (health.Status, error) { return health.Pass, nil }},
		{Name: "slow", Check: func(ctx context.Context) (health.Status, error) {
			<-ctx.Done()
			time.Sleep(time.Second)
			return health.Pass, nil
		}},
		{Name: "broken", Check: func(context.Context) (health.Status, error) { return health.Pass, errors.New("postgres://secret") }},
	}}
	mux := http.NewServeMux()
	h.Register(mux)
	rec := httptest.NewRecorder()
	start := time.Now()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/health/ready", nil))
	if rec.Code != 503 || rec.Header().Get("Content-Type") != "application/health+json" || time.Since(start) > 500*time.Millisecond {
		t.Fatal(rec.Code, rec.Body.String())
	}
	var body struct {
		Status string
		Checks map[string][]struct{ Status string }
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if body.Checks["db"][0].Status != "pass" || body.Checks["slow"][0].Status != "fail" || body.Checks["broken"][0].Status != "fail" {
		t.Fatal(rec.Body.String())
	}
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/health/live", nil))
	if rec.Code != 200 || rec.Body.String() != "{\"status\":\"pass\",\"checks\":{}}\n" {
		t.Fatal(rec.Code, rec.Body.String())
	}
}
