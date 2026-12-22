package authorization

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

// Grants are what a subject holds: the patterns of its roles, its direct allows and denies.
type Grants struct {
	Roles, Allow, Deny []string
}

// GrantsStore reads a subject's grants (the application's tables).
type GrantsStore interface {
	Grants(ctx context.Context, subjectID string) (Grants, error)
}

// The claims an API key puts on its user: the key's id, "full" access or the permissions it lists.
const (
	ClaimAPIKeyID         = "api_key_id"
	ClaimAPIKeyAccess     = "api_key_access"
	ClaimAPIKeyPermission = "api_key_permission"
)

// Options configure an Authorizer.
type Options struct {
	Catalog *Catalog
	Store   GrantsStore
	Cache   *caching.Cache // default: in memory
	TTL     time.Duration  // default 5 min
	// Features says whether a feature is on; required when a permission declares one.
	Features func(ctx context.Context, feature string) (bool, error)
}

// Authorizer checks permissions.
type Authorizer struct{ o Options }

// New is an authorizer over o.
func New(o Options) (*Authorizer, error) {
	if o.Cache == nil {
		o.Cache = caching.NewMemory(caching.Options{})
	}
	if o.TTL == 0 {
		o.TTL = 5 * time.Minute
	}
	if o.Features == nil {
		for _, d := range o.Catalog.Definitions {
			if d.Feature != "" {
				return nil, fmt.Errorf("authorization: %s declares a feature: set Features", d.Key)
			}
		}
	}
	return &Authorizer{o}, nil
}

// invalidateAll can't list a shared cache's keys, so entries carry a generation it moves on.
func (a *Authorizer) generation(ctx context.Context) int64 {
	var g int64
	_, _ = a.o.Cache.Get(ctx, "authz:generation", &g)
	return g
}

func (a *Authorizer) load(ctx context.Context, subject string) ([]string, error) {
	key := fmt.Sprintf("authz:%d:%s", a.generation(ctx), subject)
	return caching.GetOrSet(ctx, a.o.Cache, key, a.o.TTL, func(ctx context.Context) ([]string, error) {
		g, err := a.o.Store.Grants(ctx, subject)
		if err != nil {
			return nil, err
		}
		allowed := append(slices.Clone(g.Roles), g.Allow...)
		keys := []string{}
		for _, d := range a.o.Catalog.Definitions {
			if IsGranted(d.Key, allowed, g.Deny) {
				keys = append(keys, d.Key)
			}
		}
		return keys, nil
	})
}

// keyList is the API key's list when the running request uses a listed key of subject.
func keyList(ctx context.Context, subject string) ([]string, bool) {
	u := usercontext.From(ctx)
	if u == nil || u.ID != subject || u.Claims[ClaimAPIKeyID] == nil || u.Claims[ClaimAPIKeyAccess] == "full" {
		return nil, false
	}
	switch v := u.Claims[ClaimAPIKeyPermission].(type) {
	case string:
		return []string{v}, true
	case []string:
		return v, true
	case []any:
		out := make([]string, 0, len(v))
		for _, x := range v {
			out = append(out, fmt.Sprint(x))
		}
		return out, true
	}
	return []string{}, true
}

func (a *Authorizer) declared(p string) (*Definition, error) {
	d := a.o.Catalog.Find(p)
	if d == nil {
		return nil, fmt.Errorf("authorization: permission %q is not declared in the catalog", p)
	}
	return d, nil
}

// Has reports whether subject holds permission (and, for an API key request, the key lists it).
func (a *Authorizer) Has(ctx context.Context, subject, permission string) (bool, error) {
	if _, err := a.declared(permission); err != nil {
		return false, err
	}
	keys, err := a.load(ctx, subject)
	if err != nil {
		return false, err
	}
	listed, bounded := keyList(ctx, subject)
	return slices.Contains(keys, permission) && (!bounded || slices.Contains(listed, permission)), nil
}

// Effective is every declared key subject holds.
func (a *Authorizer) Effective(ctx context.Context, subject string) ([]string, error) {
	keys, err := a.load(ctx, subject)
	if err != nil {
		return nil, err
	}
	if listed, bounded := keyList(ctx, subject); bounded {
		return slices.DeleteFunc(slices.Clone(keys), func(k string) bool { return !slices.Contains(listed, k) }), nil
	}
	return keys, nil
}

// Authorize fails unless the current user holds every permission: 404 Tars.FeatureDisabled when one sits behind a
// feature that is off, 403 Tars.PermissionDenied otherwise.
func (a *Authorizer) Authorize(ctx context.Context, permissions ...string) error {
	for _, p := range permissions {
		d, err := a.declared(p)
		if err != nil {
			return err
		}
		if d.Feature != "" {
			on, err := a.o.Features(ctx, d.Feature)
			if err != nil {
				return err
			}
			if !on {
				return &core.Error{Type: core.NotFound, Code: core.CodeFeatureDisabled, Detail: fmt.Sprintf("Feature '%s' is disabled.", d.Feature)}
			}
		}
	}
	u := usercontext.From(ctx)
	if u == nil {
		return &core.Error{Type: core.Forbidden, Code: core.CodePermissionDenied, Detail: "The request has no subject to authorize."}
	}
	for _, p := range permissions {
		ok, err := a.Has(ctx, u.ID, p)
		if err != nil {
			return err
		}
		if !ok {
			return &core.Error{Type: core.Forbidden, Code: core.CodePermissionDenied, Detail: fmt.Sprintf("Permission '%s' is required.", p)}
		}
	}
	return nil
}

// Invalidate drops subject's cached permissions (after its roles or grants change).
func (a *Authorizer) Invalidate(ctx context.Context, subject string) error {
	return a.o.Cache.Delete(ctx, fmt.Sprintf("authz:%d:%s", a.generation(ctx), subject))
}

// InvalidateAll drops every cached permission (after a role's patterns change).
func (a *Authorizer) InvalidateAll(ctx context.Context) error {
	return a.o.Cache.Set(ctx, "authz:generation", a.generation(ctx)+1, 0)
}

// Require is middleware that answers through onError unless the user holds every permission.
func (a *Authorizer) Require(onError func(http.ResponseWriter, *http.Request, error), permissions ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if err := a.Authorize(r.Context(), permissions...); err != nil {
				onError(w, r, err)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
