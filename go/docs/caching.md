# Caching

`caching.Cache` stores JSON values under `<prefix>:<key>` (`tars-cache:` by default), the same keys and values as the
.NET and Node packages, so services in any language can share one Redis.

```go
cache := caching.NewMemory(caching.Options{DefaultTTL: time.Minute})        // one instance, tests
cache := redis.NewCache(goredisClient, caching.Options{})                    // github.com/redis/go-redis/v9

err := cache.Set(ctx, "user:42", user, 5*time.Minute)   // 0 = the default TTL
found, err := cache.Get(ctx, "user:42", &user)
ok, err := cache.SetIfAbsent(ctx, "lock:x", 1, time.Minute) // atomic: one caller wins
n, err := cache.Increment(ctx, "counter", time.Minute)       // atomic; the first call sets the expiry
user, err := caching.GetOrSet(ctx, cache, "user:42", 0, loadUser)
```

A store is a `caching.Backend` (five methods over strings); bring your own for another database.
`redis.Check(client)` is a readiness check for the `health` package.
