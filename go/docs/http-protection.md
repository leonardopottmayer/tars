# Health, rate limits and idempotency

```go
(&health.Health{Checks: []health.Check{{Name: "postgres", Check: func(ctx context.Context) (health.Status, error) {
    return health.Pass, db.PingContext(ctx)
}}}}).Register(mux)

limits := &ratelimit.Limits{Cache: redisCache, Policies: map[string]ratelimit.Policy{"login": {Quota: 10, Window: 3600}}}
mux.Handle("POST /sign-in", limits.Middleware("login", web.Options{})(signIn))

keys := &idempotency.Store{Cache: redisCache}
mux.Handle("POST /orders", keys.Middleware(true, web.Options{})(createOrder))
```

- **Health** (spec/health.md): liveness runs no check; readiness runs every check in parallel, each `fail` on an error
  or after 5 seconds, logged but never in the body. 200 for `pass` and `warn`, 503 for `fail`.
- **Rate limits** (spec/headers.md): windows aligned on the clock, so instances sharing Redis count together; the
  partition is the tenant and the user, or the address for anonymous callers (`Limits.Partition` replaces it). A cache
  outage lets requests through, logged.
- **Idempotency** (spec/headers.md): the key is scoped to the tenant and subject; a 2xx or 4xx answer is kept for 24
  hours, a 5xx, 429 or panic releases the key. Mount both after `usercontext` and `multitenancy`.
