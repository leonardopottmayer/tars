// Package featureflags holds global switches that turn a module or a capability off for everyone, declared in code,
// overridden by an administrator, read through OpenFeature. Per-user rules are authorization's:
// authorization.Options{Features: featureflags.Enabled(client)}.
package featureflags

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/core"
	"github.com/open-feature/go-sdk/openfeature"
)

// Definition is a flag as declared by the module that owns it.
type Definition struct {
	Key string
	// Off makes the flag off while no override is stored (the default is on).
	Off bool
	// Parent is the key of a flag this one is off with.
	Parent string
}

// Catalog is every declared flag.
type Catalog struct {
	Definitions []Definition
	byKey       map[string]Definition
}

// NewCatalog refuses blank or duplicate keys, unknown parents and parent cycles: a typo stops the application at
// startup.
func NewCatalog(modules ...[]Definition) (*Catalog, error) {
	c := &Catalog{byKey: map[string]Definition{}}
	for _, m := range modules {
		for _, d := range m {
			if strings.TrimSpace(d.Key) == "" {
				return nil, fmt.Errorf("featureflags: a flag has a blank key")
			}
			if _, dup := c.byKey[d.Key]; dup {
				return nil, fmt.Errorf("featureflags: %q is declared twice", d.Key)
			}
			c.byKey[d.Key] = d
			c.Definitions = append(c.Definitions, d)
		}
	}
	for _, d := range c.Definitions {
		seen := map[string]bool{d.Key: true}
		for p := d.Parent; p != ""; p = c.byKey[p].Parent {
			if _, ok := c.byKey[p]; !ok {
				return nil, fmt.Errorf("featureflags: %q has an unknown parent %q", d.Key, p)
			}
			if seen[p] {
				return nil, fmt.Errorf("featureflags: %q is in a parent cycle", d.Key)
			}
			seen[p] = true
		}
	}
	return c, nil
}

// Store reads the overrides an administrator stored. Writing them is the application's; call Invalidate after.
type Store interface {
	Overrides(ctx context.Context) (map[string]bool, error)
}

// MemoryStore keeps overrides in memory: tests, and applications that switch flags only in code.
type MemoryStore struct {
	mu        sync.Mutex
	overrides map[string]bool
}

func (s *MemoryStore) Overrides(context.Context) (map[string]bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]bool, len(s.overrides))
	for k, v := range s.overrides {
		out[k] = v
	}
	return out, nil
}

// Set stores an override; nil removes it.
func (s *MemoryStore) Set(key string, enabled *bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.overrides == nil {
		s.overrides = map[string]bool{}
	}
	if enabled == nil {
		delete(s.overrides, key)
	} else {
		s.overrides[key] = *enabled
	}
}

// State is a flag's state: its stored override (nil: the default applies) and whether it is on with its ancestors.
type State struct {
	Definition Definition
	Override   *bool
	Enabled    bool
}

const cacheKey = "feature-flags:overrides"

// Flags is the administration side; code reads a flag through OpenFeature, answered by Flags as a provider.
type Flags struct {
	Catalog *Catalog
	Store   Store
	// Cache holds the overrides; a shared one (Redis) makes Invalidate reach every instance. Default: in memory.
	Cache *caching.Cache
	// TTL of the cached overrides; default 5 minutes.
	TTL time.Duration

	once sync.Once
}

func (f *Flags) cache() *caching.Cache {
	f.once.Do(func() {
		if f.Cache == nil {
			f.Cache = caching.NewMemory(caching.Options{})
		}
		if f.TTL == 0 {
			f.TTL = 5 * time.Minute
		}
	})
	return f.Cache
}

// ponytail: an Invalidate racing a load can cache the old overrides until TTL; .NET guards it with a version check.
func (f *Flags) overrides(ctx context.Context) (map[string]bool, error) {
	return caching.GetOrSet(ctx, f.cache(), cacheKey, f.TTL, f.Store.Overrides)
}

func (f *Flags) enabled(d Definition, stored map[string]bool) bool {
	for ok := true; ok; d, ok = f.Catalog.byKey[d.Parent] {
		on, set := stored[d.Key]
		if !set {
			on = !d.Off
		}
		if !on {
			return false
		}
	}
	return true
}

// All is every declared flag's state, in declaration order.
func (f *Flags) All(ctx context.Context) ([]State, error) {
	stored, err := f.overrides(ctx)
	if err != nil {
		return nil, err
	}
	states := make([]State, len(f.Catalog.Definitions))
	for i, d := range f.Catalog.Definitions {
		states[i] = State{Definition: d, Enabled: f.enabled(d, stored)}
		if v, ok := stored[d.Key]; ok {
			states[i].Override = &v
		}
	}
	return states, nil
}

// Invalidate drops the cached overrides: call it after an override is written.
func (f *Flags) Invalidate(ctx context.Context) error { return f.cache().Delete(ctx, cacheKey) }

// Metadata names the provider.
func (f *Flags) Metadata() openfeature.Metadata { return openfeature.Metadata{Name: "Tars"} }

// Hooks: none.
func (f *Flags) Hooks() []openfeature.Hook { return nil }

// BooleanEvaluation answers OpenFeature: global (the evaluation context is ignored); the reason is STATIC for a
// stored override, DEFAULT for the declared default, DISABLED when an ancestor is off; the variant on or off. An
// undeclared key answers the caller's default with FLAG_NOT_FOUND.
func (f *Flags) BooleanEvaluation(ctx context.Context, flag string, defaultValue bool, _ openfeature.FlattenedContext) openfeature.BoolResolutionDetail {
	d, ok := f.Catalog.byKey[flag]
	if !ok {
		return openfeature.BoolResolutionDetail{Value: defaultValue, ProviderResolutionDetail: openfeature.ProviderResolutionDetail{
			Reason: openfeature.ErrorReason, ResolutionError: openfeature.NewFlagNotFoundResolutionError(fmt.Sprintf("Feature flag '%s' is not declared.", flag))}}
	}
	stored, err := f.overrides(ctx)
	if err != nil {
		return openfeature.BoolResolutionDetail{Value: defaultValue, ProviderResolutionDetail: openfeature.ProviderResolutionDetail{
			Reason: openfeature.ErrorReason, ResolutionError: openfeature.NewGeneralResolutionError(err.Error())}}
	}
	enabled := f.enabled(d, stored)
	own, set := stored[flag]
	if !set {
		own = !d.Off
	}
	reason := openfeature.StaticReason
	switch {
	case own && !enabled:
		reason = openfeature.DisabledReason
	case !set:
		reason = openfeature.DefaultReason
	}
	variant := "off"
	if enabled {
		variant = "on"
	}
	return openfeature.BoolResolutionDetail{Value: enabled, ProviderResolutionDetail: openfeature.ProviderResolutionDetail{Reason: reason, Variant: variant}}
}

func mismatch() openfeature.ProviderResolutionDetail {
	return openfeature.ProviderResolutionDetail{Reason: openfeature.ErrorReason,
		ResolutionError: openfeature.NewTypeMismatchResolutionError("Tars feature flags are boolean.")}
}

func (f *Flags) StringEvaluation(_ context.Context, _ string, v string, _ openfeature.FlattenedContext) openfeature.StringResolutionDetail {
	return openfeature.StringResolutionDetail{Value: v, ProviderResolutionDetail: mismatch()}
}

func (f *Flags) FloatEvaluation(_ context.Context, _ string, v float64, _ openfeature.FlattenedContext) openfeature.FloatResolutionDetail {
	return openfeature.FloatResolutionDetail{Value: v, ProviderResolutionDetail: mismatch()}
}

func (f *Flags) IntEvaluation(_ context.Context, _ string, v int64, _ openfeature.FlattenedContext) openfeature.IntResolutionDetail {
	return openfeature.IntResolutionDetail{Value: v, ProviderResolutionDetail: mismatch()}
}

func (f *Flags) ObjectEvaluation(_ context.Context, _ string, v any, _ openfeature.FlattenedContext) openfeature.InterfaceResolutionDetail {
	return openfeature.InterfaceResolutionDetail{Value: v, ProviderResolutionDetail: mismatch()}
}

// Client is what the guards need from an OpenFeature client.
type Client interface {
	BooleanValue(ctx context.Context, flag string, defaultValue bool, evalCtx openfeature.EvaluationContext, options ...openfeature.Option) (bool, error)
}

// Enabled reads a flag through the client, an undeclared one as off: authorization.Options.Features.
func Enabled(c Client) func(ctx context.Context, key string) (bool, error) {
	return func(ctx context.Context, key string) (bool, error) {
		on, _ := c.BooleanValue(ctx, key, false, openfeature.EvaluationContext{})
		return on, nil
	}
}

// Require fails with a 404 Tars.FeatureDisabled when one of the flags is off.
func Require(ctx context.Context, c Client, keys ...string) error {
	for _, key := range keys {
		if on, _ := c.BooleanValue(ctx, key, false, openfeature.EvaluationContext{}); !on {
			return core.NewNotFound(core.CodeFeatureDisabled, fmt.Sprintf("Feature '%s' is disabled.", key))
		}
	}
	return nil
}

// Middleware lets a request go on only while the flags are on; the error goes to onError (web.Options.WriteError).
func Middleware(c Client, onError func(http.ResponseWriter, *http.Request, error), keys ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if err := Require(r.Context(), c, keys...); err != nil {
				onError(w, r, err)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
