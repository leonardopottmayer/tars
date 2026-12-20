// Package redis is the Redis store of the caching package, over github.com/redis/go-redis.
package redis

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	goredis "github.com/redis/go-redis/v9"
)

// Backend stores entries in Redis through a client the application owns (and closes).
type Backend struct{ Client goredis.UniversalClient }

var _ caching.Backend = Backend{}

// NewCache is a cache over client.
func NewCache(client goredis.UniversalClient, o caching.Options) *caching.Cache {
	return caching.New(Backend{Client: client}, o)
}

func (b Backend) Get(ctx context.Context, key string) (string, bool, error) {
	v, err := b.Client.Get(ctx, key).Result()
	if errors.Is(err, goredis.Nil) {
		return "", false, nil
	}
	return v, err == nil, err
}

func (b Backend) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	return b.Client.Set(ctx, key, value, ms(ttl)).Err()
}

func (b Backend) SetIfAbsent(ctx context.Context, key, value string, ttl time.Duration) (bool, error) {
	err := b.Client.SetArgs(ctx, key, value, goredis.SetArgs{Mode: "NX", TTL: ms(ttl)}).Err()
	if errors.Is(err, goredis.Nil) {
		return false, nil
	}
	return err == nil, err
}

// INCR and the expiry of a new counter in one step: a counter is never left without its expiry.
var increment = goredis.NewScript(`local n = redis.call('INCR', KEYS[1]) if n == 1 and ARGV[1] ~= '' then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return n`)

func (b Backend) Increment(ctx context.Context, key string, ttl time.Duration) (int64, error) {
	arg := ""
	if ttl > 0 {
		arg = strconv.FormatInt(ms(ttl).Milliseconds(), 10)
	}
	return increment.Run(ctx, b.Client, []string{key}, arg).Int64()
}

func (b Backend) Delete(ctx context.Context, key string) error { return b.Client.Del(ctx, key).Err() }

// Check is a readiness check for the health package: a PING.
func Check(client goredis.UniversalClient) func(context.Context) error {
	return func(ctx context.Context) error { return client.Ping(ctx).Err() }
}

// ms rounds a positive ttl up to at least a millisecond, as Redis needs.
func ms(ttl time.Duration) time.Duration {
	if ttl > 0 && ttl < time.Millisecond {
		return time.Millisecond
	}
	return ttl
}
