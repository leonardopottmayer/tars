# Realtime

```go
hub := &realtime.Hub{
    Backplane: &redis.Backplane{Client: redisClient}, // tars:realtime, shared with .NET and Node; default in memory
    Handlers: map[string]realtime.Handler{
        "chat.send-message": func(ctx context.Context, r realtime.Request, c *realtime.Connection) (any, error) {
            c.Join("room-1")
            return map[string]string{"messageId": "88"}, nil // the tars.ack's data
        },
    },
}
if err := hub.Start(); err != nil { ... }
auth := usercontext.Middleware(verifier.Bearer("tars.at"), web.Options{}.WriteError)
mux.Handle("GET /events", auth(hub.SSE(web.Options{})))
mux.Handle("GET /ws", auth(hub.WebSocket(web.Options{})))

hub.Publish(ctx, realtime.Target{Tenant: "acme", User: "42"}, "orders.order-paid", payload, 1)
```

- A connection's user and tenant come from `usercontext` and `multitenancy` (mount them first); without a user the
  answer is 401 unless `AllowAnonymous`. The stream ends (SSE) or closes with `4401` (WebSocket) when the token
  expires.
- SSE: `retry: 3000`, then `Last-Event-ID` replays the kept messages after it (the last 1000, 5 minutes) or sends
  `tars.reset`; a heartbeat after 15 s of silence.
- WebSocket: subprotocol `tars.v1` (another one is refused with 400), text frames only (`1003`), 64 KiB (`1009`),
  pings every 15 s; a connection that falls behind is closed with `1013` (SSE: the stream ends) so it reconnects and
  replays.
- Client requests: `{"type", "id", "data"}`; an unknown type or one in the `tars` area is
  `Tars.Realtime.UnknownMessage`, a malformed one `Tars.Realtime.InvalidMessage`; a handler error is its Problem
  Details without `instance`.
