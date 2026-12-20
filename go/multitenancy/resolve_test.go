package multitenancy_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

func TestConformance(t *testing.T) {
	var v struct {
		BaseDomain string
		Cases      []struct {
			Claim, Header, Host *string
			Reason              string
			Expect              struct {
				Tenant *string
				Error  string
			}
		}
	}
	conformance.Load(t, "tenant-resolution", &v)
	res := multitenancy.Resolution{Sources: []multitenancy.Source{
		multitenancy.ClaimSource(""), multitenancy.HeaderSource(""), multitenancy.SubdomainSource(v.BaseDomain),
	}}
	for i, c := range v.Cases {
		r := httptest.NewRequest("GET", "/", nil)
		r.Host = ""
		if c.Host != nil {
			r.Host = *c.Host
		}
		if c.Header != nil {
			r.Header.Set("X-Tenant-Key", *c.Header)
		}
		if c.Claim != nil {
			r = r.WithContext(usercontext.With(r.Context(), usercontext.FromClaims(map[string]any{"sub": "u", "tenant_key": *c.Claim})))
		}
		got, err := res.Resolve(r)
		var e *core.Error
		switch {
		case c.Expect.Error != "":
			if !errors.As(err, &e) || e.Code != c.Expect.Error || e.Status() != 403 {
				t.Errorf("case %d %s: %v", i, c.Reason, err)
			}
		case c.Expect.Tenant == nil:
			if got != nil || err != nil {
				t.Errorf("case %d %s: %+v %v", i, c.Reason, got, err)
			}
		default:
			if err != nil || got == nil || got.Key != *c.Expect.Tenant {
				t.Errorf("case %d %s: %+v %v", i, c.Reason, got, err)
			}
		}
	}
	var e *core.Error
	if _, err := multitenancy.Require(context.Background()); !errors.As(err, &e) || e.Code != core.CodeTenantRequired || e.Status() != 400 {
		t.Fatal(err)
	}
}
