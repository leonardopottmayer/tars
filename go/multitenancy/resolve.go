package multitenancy

import (
	"context"
	"net"
	"net/http"
	"strings"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

// HeaderName carries the tenant key on HTTP calls.
const HeaderName = "X-Tenant-Key"

// Source is one place a request names its tenant: the key, or "" when it names none here.
type Source func(r *http.Request) string

// ClaimSource reads the token's claim (tenant_key when empty) from usercontext's user: mount after its middleware.
func ClaimSource(claim string) Source {
	if claim == "" {
		claim = "tenant_key"
	}
	return func(r *http.Request) string {
		if u := usercontext.From(r.Context()); u != nil {
			s, _ := u.Claims[claim].(string)
			return s
		}
		return ""
	}
}

// HeaderSource reads a header, X-Tenant-Key when empty.
func HeaderSource(name string) Source {
	if name == "" {
		name = HeaderName
	}
	return func(r *http.Request) string { return strings.TrimSpace(r.Header.Get(name)) }
}

// SubdomainSource reads the one label in front of baseDomain, the host in lowercase and without its port.
func SubdomainSource(baseDomain string) Source {
	suffix := "." + strings.ToLower(strings.TrimSpace(baseDomain))
	return func(r *http.Request) string {
		host := strings.ToLower(r.Host)
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		label, ok := strings.CutSuffix(host, suffix)
		if !ok || label == "" || strings.Contains(label, ".") {
			return ""
		}
		return label
	}
}

// StaticSource is always the same tenant: single-tenant deployments, scripts, tests.
func StaticSource(key string) Source { return func(*http.Request) string { return key } }

// Resolution says where the tenant comes from. Every source is read; those that name one must name the same one.
type Resolution struct {
	Sources []Source
	// Load builds the tenant from its key (code, properties from the application's store). Default: the key alone.
	Load func(ctx context.Context, key string) (*Tenant, error)
}

// Resolve is the tenant a request names: nil when no source names one, a 403 Tars.TenantMismatch when two name
// different ones.
func (res Resolution) Resolve(r *http.Request) (*Tenant, error) {
	key := ""
	for _, source := range res.Sources {
		found := source(r)
		switch {
		case found == "":
		case key == "":
			key = found
		case found != key:
			return nil, core.NewForbidden(core.CodeTenantMismatch, "The request names different tenants.")
		}
	}
	if key == "" {
		return nil, nil
	}
	if res.Load != nil {
		return res.Load(r.Context(), key)
	}
	return &Tenant{Key: key}, nil
}

// Middleware resolves the tenant before the handler runs; an error goes to onError (web.Options.WriteError).
func (res Resolution) Middleware(onError func(http.ResponseWriter, *http.Request, error)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t, err := res.Resolve(r)
			if err != nil {
				onError(w, r, err)
				return
			}
			next.ServeHTTP(w, r.WithContext(With(r.Context(), t)))
		})
	}
}

// Require is the current tenant, or a 400 Tars.TenantRequired.
func Require(ctx context.Context) (*Tenant, error) {
	if t := From(ctx); t != nil {
		return t, nil
	}
	return nil, core.NewValidation(nil, core.CodeTenantRequired, "The request names no tenant.")
}

// SetHeader passes the current tenant on an outgoing call.
func SetHeader(ctx context.Context, h http.Header) {
	if k := KeyOf(ctx); k != "" {
		h.Set(HeaderName, k)
	}
}
