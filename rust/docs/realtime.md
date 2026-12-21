# Realtime

Messages a service pushes to browsers and other clients over Server-Sent Events and WebSocket, shared between instances
(spec/realtime.md).

```rust
let hub = RealtimeHub::builder()
    .backplane(Arc::new(RedisBackplane::connect(&redis_url, None).await?))   // several instances; default: in memory
    .handle("chat.send-message", |request, connection| async move {
        // runs with the connection's user, tenant and correlation id as the current ones
        Ok(json!({ "messageId": "88" }))                                       // the tars.ack data; Err → tars.error
    })
    .build();
hub.start().await?;

let endpoint = RealtimeEndpoint::new(hub.clone()).on_connect(|connection| async move {
    connection.join("room-1");
    Ok(())
});
let app = Router::new()
    .route("/events", endpoint.sse())
    .route("/ws", endpoint.websocket())
    .layer(TenantLayer::default())                 // optional
    .layer(UserContextLayer::new(verifier))
    .layer(TarsHttpLayer::default());

hub.publish(RealtimeTarget::user("42"), "orders.order-paid", json!({ "orderId": "42" })).await?;
```

- A message is `{ id, type, version, timestamp, data }`; `publish_message` sends one you built (an event's id and time).
- A target matches every field it sets: `tenant`, `user`, `group`, `connection`; the default reaches everyone.
- The endpoints read the user, tenant and context the layers in front set. Without a user: 401 `Tars.Unauthorized`,
  unless `allow_anonymous()`. The query-string token is not read.
- SSE: `retry: 3000` first, a `: ping` after 15 s without a frame, and on `Last-Event-ID` the missed messages it
  matches, or `tars.reset` when the id wasn't kept (the last 1000, 5 minutes, `MemoryReplayStore`).
- WebSocket, subprotocol `tars.v1` (another one offered: 400): requests get `tars.ack` / `tars.error`; a binary frame
  closes with 1003, a message over 64 KiB with 1009, a peer that misses two pings is dropped.
- The connection ends when the token expires (WebSocket 4401) and when it falls more than `max_queued_messages`
  behind (1013): the client reconnects and replays instead of losing messages.
- Payload key order is kept (`serde_json`'s `preserve_order`), so frames match the other implementations byte for byte.

## Composition

| Build | Needs |
|---|---|
| `RealtimeHub::builder()...build()` | optional `Backplane`, `ReplayStore`, `RealtimeOptions`, handlers |
| `RedisBackplane::connect(url, channel)` | Redis; channel default `tars:realtime` |
| `RealtimeEndpoint::new(hub)` | the hub; `TarsHttpLayer`, `UserContextLayer` (and `TenantLayer`) in front |
