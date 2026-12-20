# Core: errors, context, configuration

## tars-core

Errors are values (decision 5): return `Result<T, TarsError>` and the HTTP crate answers them as Problem Details.

```rust
use tars_core::{TarsError, FieldError};

fn find(id: &str) -> Result<Order, TarsError> {
    Err(TarsError::not_found("Orders.NotFound", "Order not found."))
}

let invalid = TarsError::validation(vec![FieldError::new("#/quantity", "Must be positive.")])
    .with_code("Orders.InvalidOrder");
```

- `ErrorType` decides the status (`validation` 400 ... `unexpected` 500); `TarsError::code()` falls back to the type's
  `Tars.*` code; `codes::*` are the framework codes.
- `is_error_code` checks `Area.PascalCase`.
- `ProblemDetails::from_error(&error, Some(path))` builds the RFC 9457 body; `to_error()` reads one back from another
  service.
- `is_decimal` and `decimal_eq` check and compare decimal strings exactly (spec/json.md).

## tars-context

The request context lives on a tokio task-local (decision 7). The HTTP and gRPC crates start it per request; code
below reads it.

```rust
let context = tars_context::from_headers(|name| headers.get(name).and_then(|v| v.to_str().ok()));
tars_context::scope(context, async { handle().await }).await;

let correlation = tars_context::correlation_id(); // Option<String>
```

`from_headers` takes the correlation id from `X-Correlation-ID`, else the trace id of `traceparent`, else a new UUID.
`set_trace_id_source` lets tars-observability supply the trace id of a trace started here. A task started with
`tokio::spawn` does not inherit the context: wrap it in `scope` again.

## tars-config

```rust
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings { caching: Caching }

let settings: Settings = tars_config::load(Some("TARS"))?; // TARS__CACHING__DEFAULT_TTL_SECONDS=60
```

`__` separates sections, `SNAKE_CASE` becomes camelCase, strings parse as numbers and booleans where the type asks,
and a list is either `A,B` or `NAME__0`, `NAME__1`. An error names the prefix and the field.

## Composition

Nothing to build: these crates are functions and types.
