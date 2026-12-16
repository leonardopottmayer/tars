# Web.Http - Health checks

`Pottmayer.Tars.Web.Http.Health.AspNetCore` tells Docker, Kubernetes or a load balancer whether to restart the service
or send it traffic, on top of ASP.NET Core's own health checks. The rules are in [spec/health.md](../../../spec/health.md).

## Registration

```csharp
builder.Services.AddTarsHealthChecks()          // ASP.NET Core's AddHealthChecks, with a 5 s default timeout
    .AddTarsRelationalDataCheck()               // the "default" relational database (Pottmayer.Tars.Data.Relational)
    .AddTarsMongoDataCheck()                    // the "default" MongoDB database (Pottmayer.Tars.Data.Document.MongoDB)
    .AddTarsRedisCheck();                       // the cache's Redis (Pottmayer.Tars.Caching.Redis)

var app = builder.Build();
app.MapTarsHealthChecks();                      // /health/live and /health/ready, anonymous
```

Any `IHealthCheck` joins: the ones MassTransit registers for its bus, the `AspNetCore.HealthChecks.*` packages, or your
own with `AddCheck`. A check registered with its own `timeout` keeps it.

## What happens

| Endpoint | Runs | Answer |
|---|---|---|
| `GET /health/live` | no check: answering is the proof | `200` `{"status":"pass","checks":{}}` |
| `GET /health/ready` | every check, in parallel | `200` for `pass` and `warn`, `503` for `fail` |

The body is `application/health+json` (IETF draft `draft-inadarei-api-health-check-06`) with `Cache-Control: no-store`:

```json
{
  "status": "fail",
  "checks": {
    "database": [{ "status": "pass", "observedValue": 12, "observedUnit": "ms" }],
    "redis": [{ "status": "fail", "observedValue": 5000, "observedUnit": "ms" }]
  }
}
```

A check that throws or runs past its timeout fails. Its error goes to the log, never to the body.

## Another body or paths

```csharp
app.MapTarsHealthChecks("/live", "/ready", responseWriter: (ctx, report) => ctx.Response.WriteAsync(report.Status.ToString()));
```

The writer replaces the body (here ASP.NET Core's plain text); the status codes stay 200 and 503.

## Choices and trade-offs

- **Liveness checks nothing**: a database outage must not restart every container; readiness takes the instance out of
  rotation instead.
- **Anonymous, without details**: orchestrators call the endpoints without credentials, so the body shows only names,
  statuses and timings.
- **Data checks run outside any request**: a database resolved per tenant is checked as resolved without one (the
  central database). Check tenant databases with checks of your own when they matter.
