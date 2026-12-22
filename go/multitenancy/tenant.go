// Package multitenancy resolves the tenant of a request as spec/headers.md says (the token's tenant_key,
// X-Tenant-Key, the subdomain, or the application's own source; sources that disagree are refused) and carries it on
// the context.Context.
package multitenancy

import "context"

// Tenant is the tenant a request or a message runs as.
type Tenant struct {
	Key        string
	Code       string
	Properties map[string]any
}

type key struct{}

// With returns ctx running as t; a nil t runs as no tenant.
func With(ctx context.Context, t *Tenant) context.Context { return context.WithValue(ctx, key{}, t) }

// From is the current tenant, or nil.
func From(ctx context.Context) *Tenant {
	t, _ := ctx.Value(key{}).(*Tenant)
	return t
}

// KeyOf is the current tenant's key, or "".
func KeyOf(ctx context.Context) string {
	if t := From(ctx); t != nil {
		return t.Key
	}
	return ""
}
