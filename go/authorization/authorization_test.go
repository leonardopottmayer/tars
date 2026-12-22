package authorization_test

import (
	"context"
	"testing"

	"github.com/leonardopottmayer/tars/go/authorization"
	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

func TestKeys(t *testing.T) {
	var v struct {
		Cases []struct {
			Key   string
			Valid bool
		}
	}
	conformance.Load(t, "permission-keys", &v)
	for _, c := range v.Cases {
		if authorization.IsValidKey(c.Key) != c.Valid {
			t.Errorf("%q want %v", c.Key, c.Valid)
		}
	}
}

func TestGrants(t *testing.T) {
	var v struct {
		Matches []struct {
			Pattern, Key string
			Covers       bool
		}
		Grants []struct {
			Roles, Allow, Deny []string
			Expect             map[string]bool
		}
	}
	conformance.Load(t, "permission-grants", &v)
	for _, c := range v.Matches {
		if authorization.Matches(c.Pattern, c.Key) != c.Covers {
			t.Errorf("%q covers %q: want %v", c.Pattern, c.Key, c.Covers)
		}
	}
	for _, c := range v.Grants {
		for key, want := range c.Expect {
			if authorization.IsGranted(key, append(c.Roles, c.Allow...), c.Deny) != want {
				t.Errorf("%v %v %v: %s want %v", c.Roles, c.Allow, c.Deny, key, want)
			}
		}
	}
}

type store map[string]authorization.Grants

func (s store) Grants(_ context.Context, id string) (authorization.Grants, error) { return s[id], nil }

func TestAuthorizer(t *testing.T) {
	b := &authorization.Builder{}
	b.Module("finances", "").Resource("cards", "").CRUD().Module("beta", "beta-flag").Resource("things", "").Actions("run")
	cat, err := b.Build()
	if err != nil {
		t.Fatal(err)
	}
	if d := cat.Find("finances.cards.delete"); d.Requires[0] != "finances.cards.read" {
		t.Fatal(d)
	}
	featureOn := false
	a, err := authorization.New(authorization.Options{Catalog: cat, Store: store{"u1": {Roles: []string{"finances.*"}, Deny: []string{"finances.cards.delete"}}},
		Features: func(context.Context, string) (bool, error) { return featureOn, nil }})
	if err != nil {
		t.Fatal(err)
	}
	ctx := usercontext.With(context.Background(), &usercontext.User{ID: "u1"})
	if err := a.Authorize(ctx, "finances.cards.read"); err != nil {
		t.Fatal(err)
	}
	e, _ := core.AsError(a.Authorize(ctx, "finances.cards.delete"))
	if e == nil || e.Code != core.CodePermissionDenied || e.Status() != 403 {
		t.Fatal(e)
	}
	e, _ = core.AsError(a.Authorize(ctx, "beta.things.run"))
	if e == nil || e.Code != core.CodeFeatureDisabled || e.Status() != 404 {
		t.Fatal(e)
	}
	keyCtx := usercontext.With(context.Background(), &usercontext.User{ID: "u1", Claims: map[string]any{"api_key_id": "k", "api_key_permission": []any{"finances.cards.update"}}})
	if err := a.Authorize(keyCtx, "finances.cards.read"); err == nil {
		t.Fatal("API key not bounded")
	}
	if err := a.Authorize(keyCtx, "finances.cards.update"); err != nil {
		t.Fatal(err)
	}
	if _, err := (&authorization.Builder{}).Module("a", "").Resource("b", "").Actions("c", "c").Build(); err == nil {
		t.Fatal("duplicate accepted")
	}
}
