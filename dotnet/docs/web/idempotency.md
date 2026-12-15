# Web.Http - Idempotency-Key

`Pottmayer.Tars.Web.Http.Idempotency.AspNetCore` makes a `POST` or `PATCH` safe to retry: the client sends an
`Idempotency-Key` (IETF draft `draft-ietf-httpapi-idempotency-key-header`), the endpoint runs once, and a retry with the
same key gets the first response again. The rules are in [spec/headers.md](../../../spec/headers.md#idempotency).

## Registration

```csharp
builder.Services.AddTarsRedisCacheProvider();   // or memory, with a single instance: any ICacheStore
builder.AddTarsIdempotencyOptions();            // Tars:Web:Http:Idempotency

var app = builder.Build();
app.UseAuthentication();
app.UseTarsTenantResolution();                  // when multitenant
app.UseTarsIdempotency();                       // after both: keys are scoped to the tenant and the user

app.MapPost("/orders", CreateOrder).WithIdempotency();                       // the header is required
app.MapPatch("/orders/{id}", UpdateOrder).WithIdempotency(required: false); // honoured when sent
```

On controllers, `[Idempotent]` (or `[Idempotent(Required = false)]`) on the controller or the action.

`UseTarsIdempotency()` fails at startup when no `ICacheStore` is registered. Put it **after** authentication and tenant
resolution: before them every caller is anonymous, and one user could get another one's response.

## What happens

| Request | Answer |
|---|---|
| no header, key required | `400` `Tars.IdempotencyKeyMissing` |
| empty key, or over 255 characters | `400` `Tars.IdempotencyKeyInvalid` |
| first request with the key | runs; a `2xx` or `4xx` answer is kept, a `5xx`, `429` or exception releases the key |
| same key, same request, while the first runs | `409` `Tars.IdempotencyInProgress` |
| same key, same request, after it answered | the kept answer (status, body, `Content-Type`, `Location`) with `Idempotent-Replayed: true` |
| same key, another endpoint or body | `422` `Tars.IdempotencyKeyReused` |

The key is claimed with `ICacheStore.SetIfAbsentAsync`, which is atomic in memory and in Redis, so two concurrent
requests never both run. "Same request" is the SHA-256 of the method, the path and query, and the body bytes.

## appsettings

```json
{
  "Tars": {
    "Web": {
      "Http": {
        "Idempotency": {
          "Retention": "1.00:00:00",
          "ClaimTimeout": "00:01:00"
        }
      }
    }
  }
}
```

- `Retention` (24 hours): how long a kept answer is replayed.
- `ClaimTimeout` (1 minute): how long the first request holds the key; it expires on its own, so a process that dies
  mid-request does not hold the key forever. Keep it above the slowest idempotent endpoint.

## Choices and trade-offs

- **The answer is buffered**: the middleware writes it only once it knows whether to keep it. Streaming answers (SSE)
  don't belong on idempotent endpoints.
- **Several instances need a shared cache**: with the memory store, each instance has its own keys.
- **Shared with Node**: the record is the same JSON `tars-idempotency` writes, under the same key, so a .NET and a Node
  service can share one Redis.
