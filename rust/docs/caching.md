# Caching

`tars-caching` gives a `Cache` over a `CacheBackend`: values are JSON, keys `{prefix}{separator}{key}` (default
`tars-cache:key`), the same entries .NET and Node write, so the three can share one Redis.

```rust
use std::time::Duration;
use tars_caching::Cache;

let cache = Cache::memory();
cache.set("orders:42", &order, Some(Duration::from_secs(60))).await?;
let order: Option<Order> = cache.get("orders:42").await?;
let first = cache.set_if_absent("lock:42", &true, Some(Duration::from_secs(5))).await?; // atomic
let count = cache.increment("hits", Some(Duration::from_secs(60))).await?;             // atomic, keeps its expiry
let value = cache.get_or_set("report", None, || async { build().await }).await?;
```

| Backend | Crate | Notes |
|---|---|---|
| `MemoryBackend` | `tars-caching` | one process; expiry checked on read |
| `RedisBackend` | `tars-caching-redis` | `SET NX PX`, `INCR` plus `PEXPIRE` in one Lua script; `ping()` for health checks |

## Composition

| Build | Needs |
|---|---|
| `Cache::memory()` | nothing |
| `Cache::new(Arc::new(backend), CacheOptions { .. })` | a backend; options: `key_prefix`, `key_separator`, `default_ttl` |
| `RedisBackend::connect(url).await?.cache(options)` | a Redis URL; the connection reconnects by itself |

Clone the `Cache` into whatever needs it: clones share the backend.
