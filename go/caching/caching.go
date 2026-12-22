// Package caching is the cache every family and application uses, whatever the store behind it: values as JSON under
// "<prefix>:<key>", the same keys and values as the .NET and Node packages, so they can share a Redis.
package caching

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// Backend is where entries live, as strings. A ttl of 0 means the entry never expires.
type Backend interface {
	Get(ctx context.Context, key string) (value string, found bool, err error)
	Set(ctx context.Context, key, value string, ttl time.Duration) error
	// SetIfAbsent stores only when the key is absent (or expired), atomically, and says whether it did.
	SetIfAbsent(ctx context.Context, key, value string, ttl time.Duration) (bool, error)
	// Increment adds one to the integer under the key (1 when absent, created with the ttl) and returns it, atomically.
	Increment(ctx context.Context, key string, ttl time.Duration) (int64, error)
	Delete(ctx context.Context, key string) error
}

// Options shape the keys and the default expiry.
type Options struct {
	KeyPrefix    string        // default "tars-cache"
	KeySeparator string        // default ":"
	DefaultTTL   time.Duration // applied when an entry gives none; 0 means never expire
}

// Cache builds keys and (de)serializes values over a Backend.
type Cache struct {
	backend Backend
	o       Options
}

// ErrEmptyKey is returned for a blank key.
var ErrEmptyKey = errors.New("caching: key cannot be empty")

// New is a cache over backend.
func New(backend Backend, o Options) *Cache {
	if o.KeyPrefix == "" {
		o.KeyPrefix = "tars-cache"
	}
	if o.KeySeparator == "" {
		o.KeySeparator = ":"
	}
	return &Cache{backend: backend, o: o}
}

// NewMemory is a cache over a new in-process store.
func NewMemory(o Options) *Cache { return New(NewMemoryBackend(nil), o) }

func (c *Cache) key(k string) (string, error) {
	if strings.TrimSpace(k) == "" {
		return "", ErrEmptyKey
	}
	return c.o.KeyPrefix + c.o.KeySeparator + k, nil
}

func (c *Cache) ttl(ttl time.Duration) time.Duration {
	if ttl == 0 {
		return c.o.DefaultTTL
	}
	return ttl
}

// Get decodes the entry under key into v and says whether there was one.
func (c *Cache) Get(ctx context.Context, key string, v any) (bool, error) {
	k, err := c.key(key)
	if err != nil {
		return false, err
	}
	raw, found, err := c.backend.Get(ctx, k)
	if err != nil || !found {
		return false, err
	}
	return true, json.Unmarshal([]byte(raw), v)
}

// Set stores v as JSON; a ttl of 0 takes the default.
func (c *Cache) Set(ctx context.Context, key string, v any, ttl time.Duration) error {
	k, raw, err := c.encode(key, v)
	if err != nil {
		return err
	}
	return c.backend.Set(ctx, k, raw, c.ttl(ttl))
}

// SetIfAbsent stores v only when the key holds nothing, atomically: of two concurrent calls, one wins.
func (c *Cache) SetIfAbsent(ctx context.Context, key string, v any, ttl time.Duration) (bool, error) {
	k, raw, err := c.encode(key, v)
	if err != nil {
		return false, err
	}
	return c.backend.SetIfAbsent(ctx, k, raw, c.ttl(ttl))
}

// Increment adds one to the counter under key and returns it; the first call sets the expiry, later ones keep it.
func (c *Cache) Increment(ctx context.Context, key string, ttl time.Duration) (int64, error) {
	k, err := c.key(key)
	if err != nil {
		return 0, err
	}
	return c.backend.Increment(ctx, k, c.ttl(ttl))
}

// Delete removes the entry under key.
func (c *Cache) Delete(ctx context.Context, key string) error {
	k, err := c.key(key)
	if err != nil {
		return err
	}
	return c.backend.Delete(ctx, k)
}

// Has says whether key holds an entry.
func (c *Cache) Has(ctx context.Context, key string) (bool, error) {
	k, err := c.key(key)
	if err != nil {
		return false, err
	}
	_, found, err := c.backend.Get(ctx, k)
	return found, err
}

func (c *Cache) encode(key string, v any) (string, string, error) {
	k, err := c.key(key)
	if err != nil {
		return "", "", err
	}
	raw, err := json.Marshal(v)
	return k, string(raw), err
}

// GetOrSet returns the cached value, or runs factory, caches its result and returns it.
// ponytail: no single-flight; concurrent misses each run the factory. Add golang.org/x/sync/singleflight if one is expensive.
func GetOrSet[T any](ctx context.Context, c *Cache, key string, ttl time.Duration, factory func(context.Context) (T, error)) (T, error) {
	var v T
	if found, err := c.Get(ctx, key, &v); err != nil || found {
		return v, err
	}
	v, err := factory(ctx)
	if err != nil {
		return v, err
	}
	return v, c.Set(ctx, key, v, ttl)
}
