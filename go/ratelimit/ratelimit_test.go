package ratelimit_test

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/ratelimit"
	"github.com/leonardopottmayer/tars/go/web"
)

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func TestConformance(t *testing.T) {
	var v struct {
		Windows []struct {
			NowMs, Window, WindowStart, Reset int64
		}
		Partitions []struct {
			Tenant, Subject, IP *string
			Partition           string
		}
		CounterKeys []struct {
			Policy, Partition, CounterKey string
			WindowStart                   int64
		}
		Headers []struct {
			Policy                      string
			Quota, Window, Count, NowMs int64
			Expect                      struct {
				RateLimitPolicy, RateLimit string
				Limited                    bool
				RetryAfter                 int64
			}
		}
		PolicyNames []struct {
			Name  string
			Valid bool
		}
	}
	conformance.Load(t, "rate-limits", &v)
	for _, c := range v.Windows {
		now := time.UnixMilli(c.NowMs)
		if ratelimit.WindowStart(now, c.Window) != c.WindowStart || ratelimit.Reset(now, c.Window) != c.Reset {
			t.Errorf("window %+v", c)
		}
	}
	for _, c := range v.Partitions {
		if got := ratelimit.Partition(str(c.Tenant), str(c.Subject), str(c.IP)); got != c.Partition {
			t.Errorf("partition %s", got)
		}
	}
	for _, c := range v.CounterKeys {
		if ratelimit.CounterKey(c.Policy, c.Partition, c.WindowStart) != c.CounterKey {
			t.Errorf("key %+v", c)
		}
	}
	for _, c := range v.PolicyNames {
		if ratelimit.IsValidPolicyName(c.Name) != c.Valid {
			t.Errorf("name %q", c.Name)
		}
	}
	// The headers through Hit: count-1 earlier requests in the same window, then this one.
	for _, c := range v.Headers {
		now := time.UnixMilli(c.NowMs)
		l := &ratelimit.Limits{Cache: caching.NewMemory(caching.Options{}), Policies: map[string]ratelimit.Policy{c.Policy: {c.Quota, c.Window}}, Now: func() time.Time { return now }}
		var h http.Header
		var limited bool
		for range c.Count {
			h, limited = l.Hit(t.Context(), c.Policy, "p")
		}
		retry := h.Get("Retry-After")
		if h.Get("RateLimit-Policy") != c.Expect.RateLimitPolicy || h.Get("RateLimit") != c.Expect.RateLimit || limited != c.Expect.Limited ||
			(c.Expect.Limited && retry != strconv.FormatInt(c.Expect.RetryAfter, 10)) {
			t.Errorf("headers %+v: %v %v", c, h, limited)
		}
	}
}

func TestMiddleware(t *testing.T) {
	l := &ratelimit.Limits{Cache: caching.NewMemory(caching.Options{}), Policies: map[string]ratelimit.Policy{"login": {Quota: 1, Window: 60}}}
	if err := l.Validate(); err != nil {
		t.Fatal(err)
	}
	h := l.Middleware("login", web.Options{})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	r := httptest.NewRequest("POST", "/login", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code != 204 || !strings.HasPrefix(rec.Header().Get("RateLimit"), `"login";a=0;w=`) {
		t.Fatal(rec.Code, rec.Header())
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code != 429 || rec.Header().Get("Retry-After") == "" || !strings.Contains(rec.Body.String(), "Tars.RateLimited") {
		t.Fatal(rec.Code, rec.Body.String())
	}
	if (&ratelimit.Limits{Policies: map[string]ratelimit.Policy{"Login": {1, 1}}}).Validate() == nil {
		t.Fatal("an uppercase policy name accepted")
	}
}
