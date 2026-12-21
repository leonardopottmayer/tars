# HTTP (axum)

`tars-http` makes an axum app answer as spec/http-responses.md says.

```rust
use axum::{Router, routing::{get, post}};
use tars_core::TarsError;
use tars_http::{HttpError, Json, TarsHttpLayer, TarsHttpOptions};

async fn get_order(Path(id): Path<String>) -> Result<axum::Json<Order>, HttpError> {
    let order = repo.find(&id).await.map_err(HttpError::internal)?   // any other error: 500, details hidden
        .ok_or_else(|| TarsError::not_found("Orders.NotFound", "Order not found."))?;
    Ok(axum::Json(order))
}

async fn create(Json(order): Json<NewOrder>) -> Result<(StatusCode, axum::Json<Order>), HttpError> { ... }

let app = Router::new()
    .route("/orders/{id}", get(get_order))
    .route("/orders", post(create))
    .layer(TarsHttpLayer::new(TarsHttpOptions { include_trace_id: false }));   // outermost
```

| Piece | What it does |
|---|---|
| `HttpError` | `From<TarsError>`: Problem Details with the status of the error type; `HttpError::internal(e)` logs and answers 500 `Tars.InternalServerError` |
| `Json<T>` | the body extractor; a field of the wrong type is 400 with `errors: [{ pointer: "#/items/0/sku" }]`, no JSON content type 415 |
| `TarsHttpLayer` | request context from `X-Correlation-ID`/`traceparent`, echoes `X-Correlation-ID`, fills `instance` (and `traceId` if configured), turns axum's own 404/405/plain-text rejections and panics into Problem Details |
| `pagination_headers(page, size, total)` | the four `X-Pagination-*` headers; return them with the body: `(headers, Json(items))` |
| `Envelope::new(data)` | the optional `{ success, data, traceId }` envelope of .NET and Node |

A body the application writes itself with a JSON content type on a 4xx is left alone; only empty and `text/plain`
error bodies are replaced.

## OpenAPI

`tars_http::openapi` works on the document as a `serde_json::Value`, whatever generated it:

```rust
let mut doc = serde_json::to_value(ApiDoc::openapi())?;   // utoipa, aide, or a file
tars_http::openapi::with_tars_errors(&mut doc, &[]);      // HttpProblem + 400/401/403/404/409/422/500 on every operation
```

`problem_schema()`, `decimal_schema()`, `int64_schema()` and `envelope_schema(data)` are the schemas for properties
the generator can't describe. A status an operation already declares is kept.

## Composition

`TarsHttpLayer::new(options)` once, as the outermost layer of the router. Nothing else to build.
