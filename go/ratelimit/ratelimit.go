// Package ratelimit limits requests per named policy as spec/headers.md ("Rate limits") says: fixed windows aligned
// on the clock, a counter per partition in a shared cache, the RateLimit-Policy and RateLimit fields (IETF draft
// draft-ietf-httpapi-ratelimit-headers-12), and 429 Tars.RateLimited with Retry-After.
package ratelimit

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"github.com/leonardopottmayer/tars/go/web"
)

// The fields every limited answer carries.
const (
	PolicyHeader    = "RateLimit-Policy"
	RateLimitHeader = "RateLimit"
)

var policyName = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

// IsValidPolicyName: lowercase letters, digits and hyphens, starting with a letter.
func IsValidPolicyName(name string) bool { return policyName.MatchString(name) }

// WindowStart is the Unix second the window of now starts at: the largest multiple of window not after it.
func WindowStart(now time.Time, window int64) int64 {
	s := now.UnixMilli() / 1000
	return s / window * window
}

// Reset is the whole seconds left in the window, rounded up.
func Reset(now time.Time, window int64) int64 {
	leftMs := (WindowStart(now, window)+window)*1000 - now.UnixMilli()
	return (leftMs + 999) / 1000
}

// Partition is <tenant>:user:<subject> for a signed-in caller, <tenant>:ip:<address> otherwise; - for a missing part.
func Partition(tenant, subject, address string) string {
	if tenant == "" {
		tenant = "-"
	}
	if subject != "" {
		return tenant + ":user:" + subject
	}
	if address == "" {
		address = "-"
	}
	return tenant + ":ip:" + address
}

// CounterKey is the cache key of a counter.
func CounterKey(policy, partition string, windowStart int64) string {
	return fmt.Sprintf("ratelimit:%s:%s:%d", policy, partition, windowStart)
}

// PolicyField is RateLimit-Policy's value.
func PolicyField(policy string, quota, window int64) string {
	return fmt.Sprintf("%q;q=%d;w=%d", policy, quota, window)
}

// RateLimitField is RateLimit's value: the requests left (never below 0) and the seconds to the reset.
func RateLimitField(policy string, quota, count, reset int64) string {
	return fmt.Sprintf("%q;a=%d;w=%d", policy, max(0, quota-count), reset)
}

// Policy is a quota of requests per window of seconds.
type Policy struct{ Quota, Window int64 }

// Limits counts requests in a cache (Redis across instances).
type Limits struct {
	Cache    *caching.Cache
	Policies map[string]Policy
	// Partition replaces the default partition of a request.
	Partition func(r *http.Request) string
	Logger    *slog.Logger
	Now       func() time.Time
}

// Validate checks the policies; call it at startup.
func (l *Limits) Validate() error {
	for name, p := range l.Policies {
		if !IsValidPolicyName(name) || p.Quota <= 0 || p.Window <= 0 {
			return fmt.Errorf("ratelimit: policy %q needs a name of lowercase letters, digits and hyphens starting with a letter, and a positive quota and window", name)
		}
	}
	return nil
}

// Hit counts one request: the fields to answer with, and whether it is refused. When the counter can't be reached
// the request goes through without fields and the failure is logged.
func (l *Limits) Hit(ctx context.Context, policy, partition string) (headers http.Header, limited bool) {
	p, ok := l.Policies[policy]
	if !ok {
		panic(fmt.Sprintf("ratelimit: no policy named %q", policy))
	}
	now := time.Now()
	if l.Now != nil {
		now = l.Now()
	}
	reset := Reset(now, p.Window)
	count, err := l.Cache.Increment(ctx, CounterKey(policy, partition, WindowStart(now, p.Window)), time.Duration(reset)*time.Second)
	if err != nil {
		logger := l.Logger
		if logger == nil {
			logger = slog.Default()
		}
		logger.ErrorContext(ctx, "the rate limit counter is unavailable", "policy", policy, "error", err)
		return http.Header{}, false
	}
	headers = http.Header{}
	headers.Set(PolicyHeader, PolicyField(policy, p.Quota, p.Window))
	headers.Set(RateLimitHeader, RateLimitField(policy, p.Quota, count, reset))
	if count > p.Quota {
		headers.Set("Retry-After", strconv.FormatInt(reset, 10))
		return headers, true
	}
	return headers, false
}

// Middleware puts the requests under policy; a refused one is a 429 Problem Details written with o. Mount it after
// usercontext and multitenancy, which the default partition reads.
func (l *Limits) Middleware(policy string, o web.Options) func(http.Handler) http.Handler {
	if _, ok := l.Policies[policy]; !ok {
		panic(fmt.Sprintf("ratelimit: no policy named %q", policy))
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var partition string
			if l.Partition != nil {
				partition = l.Partition(r)
			} else {
				subject := ""
				if u := usercontext.From(r.Context()); u != nil {
					subject = u.ID
				}
				address, _, err := net.SplitHostPort(r.RemoteAddr)
				if err != nil {
					address = r.RemoteAddr
				}
				partition = Partition(multitenancy.KeyOf(r.Context()), subject, address)
			}
			headers, limited := l.Hit(r.Context(), policy, partition)
			for k, v := range headers {
				w.Header()[k] = v
			}
			if limited {
				o.WriteStatus(w, r, http.StatusTooManyRequests)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
