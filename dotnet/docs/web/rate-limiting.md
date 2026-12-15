# Web.Http - Rate limits

`Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore` limits how often a caller may hit an endpoint, and tells the client
where it stands with the `RateLimit-Policy` and `RateLimit` fields (IETF draft `draft-ietf-httpapi-ratelimit-headers`,
revision -12), so a well-behaved client slows down before it is refused. The rules are in
[spec/headers.md](../../../spec/headers.md#rate-limits).

## Registration

```csharp
builder.Services.AddTarsRedisCacheProvider();   // or memory, with a single instance: any ICacheStore
builder.AddTarsRateLimitingOptions();           // Tars:Web:Http:RateLimiting

var app = builder.Build();
app.UseForwardedHeaders();                      // behind a proxy, so anonymous callers count by their own address
app.UseAuthentication();
app.UseTarsTenantResolution();                  // when multitenant
app.UseTarsRateLimiting();                      // after them: callers count per tenant and user

app.MapPost("/auth/sign-in", SignIn).RequireTarsRateLimit("login");
app.MapGroup("/api").RequireTarsRateLimit("api");
```

On controllers, `[TarsRateLimit("login")]` on the controller or the action. An endpoint without a policy is not limited.

`UseTarsRateLimiting()` fails at startup when no `ICacheStore` is registered, and the options fail at startup when a
policy is malformed. An endpoint naming a policy that is not declared fails on its first request.

## appsettings

```json
{
  "Tars": {
    "Web": {
      "Http": {
        "RateLimiting": {
          "Policies": {
            "login": { "Quota": 5, "Window": 60 },
            "api": { "Quota": 600, "Window": 60 }
          }
        }
      }
    }
  }
}
```

- A policy allows `Quota` requests per `Window` seconds, per partition. Its name is lowercase letters, digits and
  hyphens, starting with a letter.
- **Partition**: by default the tenant and the user, or the tenant and the client address when anonymous. Give a
  policy its own in code: `AddTarsRateLimitingOptions(configure: o => o.Policies["login"].Partition = ctx => ...)`.

## What happens

| Request | Answer |
|---|---|
| within the quota | runs; `RateLimit-Policy: "login";q=5;w=60` and `RateLimit: "login";a=2;w=17` (what is left, seconds to the next window) |
| past the quota | `429` `Tars.RateLimited`, with the same fields and `Retry-After` |
| the cache can't be reached | runs without the fields; a warning is logged |

## Choices and trade-offs

- **Fixed window**, aligned on the clock: one atomic `ICacheStore.IncrementAsync` per request, and every instance
  agrees on the window. At the turn of a window a caller can get up to twice the quota in a moment; pick the quota with
  that in mind.
- **Refused requests count too**: they don't extend the wait, since the window is fixed.
- **Fail open**: an outage of the cache lets requests through rather than taking the API down.
- **Several instances need a shared cache**: with the memory store, each instance counts on its own and the real quota
  is multiplied by the number of instances.
- **Not ASP.NET Core's rate limiter**: that one counts per instance and doesn't produce the RateLimit fields. Identity's
  `RateLimitingPolicy` still takes one of its policies.
- **Shared with Node**: `tars-rate-limit` uses the same counter keys, so a .NET and a Node service on one Redis share
  the quota of a policy with the same name.
