# Realtime (v1, draft)

How a service pushes messages to browsers and other clients over Server-Sent Events ([HTML Living Standard](https://html.spec.whatwg.org/multipage/server-sent-events.html))
and WebSocket ([RFC 6455](https://www.rfc-editor.org/rfc/rfc6455)), and how its instances share those messages, so a
.NET and a Node instance behind the same load balancer serve the same clients. Values inside a payload follow the
[JSON](json.md) contract.

What the application owns: the message types it sends and receives, their payloads, which connections join which
groups, and where the endpoints live.

## The message

Everything a server pushes, on either transport, is one JSON object:

```json
{ "id": "0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1908", "type": "orders.order-paid", "version": 1, "timestamp": "2026-12-17T13:05:00Z", "data": { "orderId": "42" } }
```

| Field | Value |
|---|---|
| `id` | unique per message (a UUID). When the message comes from an integration event, the event id |
| `type` | the message name, as [events](events.md) names an event: `orders.order-paid`. The `tars` area is reserved for the messages of this contract |
| `version` | the version of `type`, from 1 |
| `timestamp` | when the fact happened, RFC 3339 in UTC |
| `data` | the payload, any JSON value, `null` included |

The fields are written in this order. It is the body of a [webhook](webhooks.md) plus its `id`: a service that already
sends an event as a webhook pushes it the same way.

## Who receives it

A message is published to a **target**: an object with any of `tenant`, `user`, `group` and `connection`. A connection
receives the message when it matches **every** field the target has; the empty target `{}` reaches every connection.

| Field | A connection matches when |
|---|---|
| `tenant` | its tenant is this key |
| `user` | its user (the token's `sub`) is this id |
| `group` | it joined this group |
| `connection` | its id is this one |

`{ "tenant": "acme", "user": "42" }` reaches the connections of user 42 in tenant acme and nobody else's. A connection
with no tenant or no user never matches a target that names one. The application adds a connection to groups when it
opens, and adds or removes it later; a group name is any non-empty string.

Vectors: `targets` in [`conformance/realtime.json`](conformance/realtime.json).

## Opening a connection

Both transports are a `GET` to an endpoint of the application, and both check it as every other request:

- **Credentials** as [headers](headers.md#credentials) says, or the access token cookie for a browser on the same site
  (`EventSource` and the browser `WebSocket` can't set headers). A token in the query string (`access_token`) is
  refused unless the application turns it on for the endpoint, since query strings end up in logs.
- **Tenant** resolved as [headers](headers.md#tenant) says; sources that disagree answer `403 Tars.TenantMismatch`.
- An endpoint requires a signed-in user unless the application allows anonymous connections: without one, `401
  Tars.Unauthorized`.

A refused connection is an ordinary HTTP response with a Problem Details body ([HTTP responses](http-responses.md)):
before the event stream starts, before the WebSocket upgrade.

The user and the tenant are fixed for the life of the connection. When the access token expires (its `exp`), the server
ends the connection (WebSocket close code `4401`, or the end of the event stream); the client opens it again with a
fresh token. A connection that falls too far behind the messages queued for it is ended the same way (`1013`), so the
client reconnects and replays instead of losing messages silently.

## Server-Sent Events

The answer is `200` with `content-type: text/event-stream`, `cache-control: no-cache` and `x-accel-buffering: no`.

| Frame | Text |
|---|---|
| first, once | `retry: 3000` LF LF: the client's reconnection delay, in milliseconds |
| a message | `id: {id}` LF `event: {type}` LF `data: {the message, compact JSON on one line}` LF LF |
| heartbeat, after 15 s without a frame | `: ping` LF LF |

`event` is the message type, so a browser listens with `source.addEventListener('orders.order-paid', ...)`; `data` is
the whole message, `id` and `type` included. Compact JSON has no line break, so `data` is always one line.

### Reconnecting

`EventSource` reconnects by itself and sends the id of the last message it received in `Last-Event-ID`. Each instance
keeps the recent messages it delivered (by default the last 1000, at most 5 minutes old), and on a reconnect:

- **The id is among them**: the server sends, in order, the messages published after it that this connection matches,
  then continues live.
- **It is not** (too old, or another instance that started after it): the server sends `tars.reset` and continues live.
  The client reloads its state, since it may have missed messages.

`tars.reset` is a message like the others, with `data: null`, sent with `id:` set to the id of the newest message the
instance kept (empty when it kept none), so the next reconnect resumes from there:

```text
id: 0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1910
event: tars.reset
data: {"id":"0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1910","type":"tars.reset","version":1,"timestamp":"2026-12-17T13:06:00Z","data":null}
```

Its message `id` is that same id (a new UUID when the instance kept none).

Vectors: `sse` and `replay` in [`conformance/realtime.json`](conformance/realtime.json).

## WebSocket

The subprotocol is `tars.v1`. The server selects it when the client offers it; a client that offers subprotocols, none
of them `tars.v1`, is refused with `400`. A client that offers none is served as `tars.v1`.

Every frame is a text frame holding one JSON object. A binary frame closes the connection with `1003`; a message over
the size limit (64 KiB by default) with `1009`. The server pings every 15 seconds; a peer that doesn't answer two pings
is closed.

**Server to client**: the messages above, one per frame.

**Client to server**: a request to the application.

```json
{ "type": "chat.send-message", "id": "c-17", "data": { "text": "hi" } }
```

| Field | Value |
|---|---|
| `type` | required; a message name as above, not in the `tars` area |
| `id` | optional; a string the client chooses to match the reply |
| `data` | optional; any JSON value |

The application handles each `type` it declares, with the connection's user and tenant as the current ones. The reply,
when the request has an `id`:

```json
{ "type": "tars.ack", "replyTo": "c-17", "data": { "messageId": "88" } }
{ "type": "tars.error", "replyTo": "c-17", "error": { "type": "about:blank", "title": "Not Found", "status": 404, "code": "Chat.RoomNotFound", "detail": "..." } }
```

`data` in `tars.ack` is what the handler returned (`null` for nothing). `error` is the Problem Details body the same
failure would have over HTTP, without `instance`. A request without `id` gets no `tars.ack`, and a `tars.error` without
`replyTo` when it fails.

| Failure | `error.code` |
|---|---|
| not JSON, not an object, `type` missing or not a valid name, `id` not a string | `Tars.Realtime.InvalidMessage` (400) |
| a `type` the application doesn't handle, or in the `tars` area | `Tars.Realtime.UnknownMessage` (404) |
| the handler throws | the error's own code, as over HTTP |

| Close code | Why |
|---|---|
| `1000` | the server or the client closed normally |
| `1001` | the server is shutting down |
| `1003` | a binary frame |
| `1009` | a message over the size limit |
| `1013` | the connection fell too far behind the messages queued for it (it reconnects instead of losing them silently) |
| `4401` | the access token expired |

Vectors: `clientMessages` in [`conformance/realtime.json`](conformance/realtime.json).

## Several instances

A message is published once and delivered by every instance to the connections it holds. Instances exchange messages
through a **backplane**; with one instance, the backplane is in memory. The default for several is Redis pub/sub, on the
channel `tars:realtime` (the prefix is configurable). Each published message is one Redis message:

```json
{ "target": { "tenant": "acme", "user": "42" }, "message": { "id": "...", "type": "orders.order-paid", "version": 1, "timestamp": "2026-12-17T13:05:00Z", "data": { "orderId": "42" } } }
```

A target field that is absent is not written. Every instance receives every message, its own included, so the messages
an instance keeps for reconnects are the same on every instance that was running.

Vectors: `backplane` in [`conformance/realtime.json`](conformance/realtime.json).

## Customizing

The heartbeat, the retry delay, how many messages are kept and for how long, the message size limit, the Redis channel,
anonymous connections and the query-string token are configuration. The backplane and the store of recent messages are
ports: an application can bring its own (a message broker, a durable store).
