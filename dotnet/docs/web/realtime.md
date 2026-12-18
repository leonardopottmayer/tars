# Web - Realtime

Server push to browsers and other clients over Server-Sent Events and WebSocket, as [spec/realtime.md](../../../spec/realtime.md)
says: one message format on both transports, targets (tenant, user, group, connection), replay of what a reconnecting
event stream missed, and a backplane so .NET and Node instances behind one load balancer serve the same clients. Raw
ASP.NET Core WebSockets, no SignalR: any client that speaks the contract connects.

## Packages

| Package | What it has |
|---|---|
| `Pottmayer.Tars.Web.Realtime.Abstractions` | `RealtimeMessage`, `RealtimeTarget`, `IRealtimePublisher`, `IRealtimeBackplane`, `IRealtimeReplayStore`, `IRealtimeConnection`, `IRealtimeMessageHandler`, `RealtimeErrors` |
| `Pottmayer.Tars.Web.Realtime` | the hub (the publisher), the wire of the contract, the in-memory backplane, the store of recent messages, `RealtimeOptions` |
| `Pottmayer.Tars.Web.Realtime.AspNetCore` | `MapTarsServerSentEvents`, `MapTarsWebSocket`, `UseTarsRealtime`, `UseTarsRealtimeQueryToken` |
| `Pottmayer.Tars.Web.Realtime.Redis` | the Redis pub/sub backplane, for several instances |

Each `AddTars*` registers one piece with `TryAdd`: register your own backplane or replay store first to replace it. None
of them registers what it depends on (the `TimeProvider`, the options): the setup below registers those too.

## Setting it up

```csharp
builder.AddTarsRealtimeOptions();                      // Tars:Web:Realtime
services.AddSingleton(TimeProvider.System);            // the hub and the replay store read the clock from it
services.AddTarsRealtimeHub();                         // also the IRealtimePublisher
services.AddTarsRealtimeBackplaneSubscription();       // the hub receives what the backplane delivers
services.AddTarsInMemoryRealtimeBackplane();           // one instance; several: Redis, below
services.AddTarsMemoryRealtimeReplayStore();
services.AddTarsRealtimeHandler<SendMessageHandler>("chat.send-message");

app.UseAuthentication();                               // the user and the tenant are resolved before the upgrade
app.UseTarsRealtime();                                 // ASP.NET Core WebSockets
app.MapTarsServerSentEvents("/events");
app.MapTarsWebSocket("/ws", ws => ws.OnConnect = (connection, http) =>
{
    connection.Join($"room-{http.Request.Query["room"]}");
    return ValueTask.CompletedTask;
});
```

The endpoints need the Tars HTTP services (`IHttpErrorMapper`), since a refused connection is answered with Problem
Details. Mapping one without the hub, its subscription, a backplane or a replay store fails at startup.

- **Credentials**: the authentication your application already runs. A browser's `EventSource` and `WebSocket` can't
  send headers: use the access token cookie, or turn on the query string for those paths with
  `app.UseTarsRealtimeQueryToken("/ws")` before `UseAuthentication` (query strings end up in logs).
- **Anonymous connections** are refused with `401 Tars.Unauthorized` unless `AllowAnonymous` is set on the endpoint.
- **The token's `exp`** ends the connection: close code `4401`, or the end of the event stream. The client reconnects
  with a fresh token.

## Publishing

```csharp
public sealed class OrderPaidPush(IRealtimePublisher publisher)
{
    public Task Handle(OrderPaid e, CancellationToken ct) =>
        publisher.PublishAsync(RealtimeTarget.ForUser(e.CustomerId), "orders.order-paid", new { e.OrderId }, id: e.EventId.ToString(), cancellationToken: ct);
}
```

A target matches a connection when every field it sets matches: `RealtimeTarget.ForUser("42", tenant: "acme")`
reaches user 42 of tenant acme. `RealtimeTarget.All` reaches every connection.

## Handling WebSocket requests

A client sends `{ "type": "chat.send-message", "id": "c-17", "data": { ... } }`. The handler registered for the type runs
in a DI scope, with the connection's user and tenant:

```csharp
public sealed class SendMessageHandler(IRealtimePublisher publisher) : IRealtimeMessageHandler
{
    public async Task<Result> HandleAsync(RealtimeRequest request, CancellationToken ct)
    {
        var text = request.Data?.GetProperty("text").GetString();
        if (string.IsNullOrWhiteSpace(text))
            return Result.Failure(Error.Validation("Chat.EmptyMessage", "The message is empty."));
        await publisher.PublishAsync(RealtimeTarget.ForGroup("room-1"), "chat.message-sent", new { text }, cancellationToken: ct);
        return Result.Success();
    }
}
```

The reply is a `tars.ack` (with the value of a `Result<T>`) or a `tars.error` with the Problem Details the same failure
would have over HTTP. Types in the `tars` area are reserved.

## Options

| `Tars:Web:Realtime` | Default | |
|---|---|---|
| `Heartbeat` | 15 s | the event stream's `: ping` and the WebSocket ping |
| `Retry` | 3 s | the reconnection delay an event stream tells the client |
| `ReplayCapacity` | 1000 | how many recent messages an instance keeps for `Last-Event-ID` |
| `ReplayWindow` | 5 min | how old they may be |
| `MaxMessageBytes` | 64 KiB | the largest WebSocket message a client may send (`1009` above it) |
| `SendQueueCapacity` | 1024 | messages waiting for a slow connection before it is closed with `1013` |

For several instances, use the Redis backplane instead of the in-memory one:

```csharp
builder.AddTarsRedisRealtimeBackplaneOptions();        // Tars:Web:Realtime:Redis
services.AddTarsRedisRealtimeBackplane();
```

`Tars:Web:Realtime:Redis:Channel` (default `tars:realtime`) is the Redis channel; the backplane uses the registered
`IConnectionMultiplexer` (`AddTarsRedisConnectionMultiplexer`).
