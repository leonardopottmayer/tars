# Health checks

`tars-health` serves spec/health.md: `/health/live` (no checks) and `/health/ready` (every check, in parallel, 5 s
timeout each), `application/health+json`, `Cache-Control: no-store`, `503` when a check fails.

```rust
let redis = RedisBackend::connect(&url).await?;
let probe = redis.clone();
let health = tars_health::Health::new()
    .check("redis", move || { let r = probe.clone(); async move { r.ping().await } })
    .check_status("queue", || async { Ok::<_, std::io::Error>(tars_health::HealthStatus::Warn) });

let app = Router::new().merge(health.router()).layer(TarsHttpLayer::default());
```

- `check` passes on `Ok` and fails on `Err`; `check_status` answers its own `pass`/`warn`/`fail`.
- A failure or timeout is logged to stderr with its error; the body has only statuses and durations.
- `body(results)` and `answer(results)` build the default answer, for an application that serves another format.

## Composition

| Build | Needs |
|---|---|
| `Health::new().timeout(..).check(name, f)...` | one async function per dependency |
| `health.router()` | merged into the app's router |
