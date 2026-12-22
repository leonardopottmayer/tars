# Observability

```go
shutdown, err := observability.Start(ctx) // OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_TRACES_EXPORTER=none, ...
defer shutdown(context.Background())

handler := observability.Handler(app, "orders")             // otelhttp server span + requestcontext.Middleware
client := &http.Client{Transport: observability.Transport(nil)} // client spans + X-Correlation-ID
logger := observability.Logger("orders")                    // slog over OTLP, with trace/span ids and tars.correlation_id
```

Configuration is the standard `OTEL_*` variables, as in .NET and Node (`autoexport`: `otlp`, `console`, `none` per
signal). A request without `traceparent` takes the trace id of its server span as its correlation id, and the
correlation id goes on the server span as `tars.correlation_id`.

An application that sets OpenTelemetry up itself calls `observability.Hook()` to tie it to `requestcontext`, and wraps
any `slog.Handler` in `observability.CorrelationHandler` to get the correlation id on its log lines.

Outgoing Telegram calls carry the bot token in the path; `Transport` masks it (`/bot***/`) in `url.full` and `url.path`.
