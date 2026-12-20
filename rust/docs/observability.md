# Observability

`tars-observability` works over `tracing`.

```rust
tars_observability::init_logs()?;                 // JSON to stdout, RUST_LOG filter (default info)

let app = Router::new()
    .route("/orders", post(create_order))
    .layer(RequestSpanLayer)                      // inside TarsHttpLayer: the correlation id is known
    .layer(TarsHttpLayer::default());
```

- Each request runs in an `http.request` span with `http.request.method`, `url.path`, `http.response.status_code` and
  `tars.correlation_id` (`CORRELATION_ATTRIBUTE`, the name .NET and Node use); log lines inside it carry those fields.
- OpenTelemetry: add `tracing-opentelemetry` with an OTLP exporter to your subscriber instead of `init_logs`, and point
  `tars_context::set_trace_id_source` at the current OTel trace id so Problem Details carry it (DECISIONS 22).
