# Tenants, rate limits and idempotency

Three axum layers for spec/headers.md. Order, outermost first: `TarsHttpLayer`, `UserContextLayer`, `TenantLayer`,
then `RateLimitLayer` / `IdempotencyLayer` with `route_layer` on the routes that need them.

```rust
let cache = RedisBackend::connect(&redis_url).await?.cache(CacheOptions::default());

let orders = Router::new()
    .route("/orders", post(create_order))
    .route_layer(IdempotencyLayer::new(cache.clone()).required())
    .route_layer(RateLimitLayer::new(cache.clone(), Policy::new("default", 100, 60)));

let app = Router::new()
    .merge(orders)
    .layer(TenantLayer::new(TenantOptions { base_domain: Some("app.example.com".into()), ..Default::default() }))
    .layer(UserContextLayer::new(verifier))
    .layer(TarsHttpLayer::default());

axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await?;
```

## Tenants (`tars-multitenancy`)

- Sources: the `tenant_key` claim, `X-Tenant-Key`, the subdomain under `base_domain` (each can be turned off). Sources
  that disagree: 403 `Tars.TenantMismatch` before the handler.
- `CurrentTenant` extractor: 400 `Tars.TenantRequired` without a tenant; `Option<CurrentTenant>` never rejects.
- `current_tenant()` anywhere below the layer; `scope(tenant, future)` for background work per tenant.
- `resolve(&sources, &options)` is the rule alone.

## Rate limits (`tars-rate-limit`)

- `Policy::new(name, quota, window_seconds)` (fails fast on a bad name); counters in tars-caching under
  `ratelimit:<policy>:<partition>:<windowStart>`, the keys .NET and Node use, so instances in all three languages share
  a limit.
- The partition is `<tenant>:user:<sub>` for a signed-in caller, `<tenant>:ip:<address>` otherwise (the address from
  `ConnectInfo`).
- `RateLimit-Policy` and `RateLimit` on every answer; 429 `Tars.RateLimited` with `Retry-After` past the quota; a cache
  failure lets the request through without the fields.

## Idempotency (`tars-idempotency`)

- `IdempotencyLayer::new(cache)` (key optional) or `.required()`; `.claim_ttl(..)` (1 min) and `.keep_for(..)` (24 h).
- Same key and body: the kept answer again with `Idempotent-Replayed: true`. Another body or endpoint: 422
  `Tars.IdempotencyKeyReused`. Concurrent: 409 `Tars.IdempotencyInProgress`. A 5xx or 429 releases the key.
- `parse_key`, `fingerprint`, `storage_key`, `decide` and `is_kept` are the rules alone.

## Composition

| Build | Needs |
|---|---|
| `TenantLayer::new(TenantOptions)` | inside `UserContextLayer` (for the claim) |
| `RateLimitLayer::new(Cache, Policy)` | a cache shared by every instance (Redis), `ConnectInfo` for anonymous callers |
| `IdempotencyLayer::new(Cache)` | a shared cache |
