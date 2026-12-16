# Web - Overview

## What is in this family

The `Web` family covers the framework's HTTP presentation layer:

- Problem Details (RFC 9457) for every error, and an optional success envelope (HTTP)
- mapping of `Result` and `Error` to HTTP
- automatic wrapping in controllers and Minimal APIs
- global exception filter
- writing of pagination headers
- Idempotency-Key: safe retries of `POST` and `PATCH`
- Rate limits: named policies per caller, with the IETF `RateLimit` fields and `429`
- Health checks: `/health/live` and `/health/ready` in health+json

## HTTP

| Package | Level | Role |
|---|---|---|
| `Pottmayer.Tars.Web.Http.Abstractions` | Abstractions | framework-agnostic HTTP contracts |
| `Pottmayer.Tars.Web.Http` | Runtime | `DefaultHttpErrorMapper`, the optional envelope, `WrapDecisionService`, core options |
| `Pottmayer.Tars.Web.Http.AspNetCore` | Host Integration | MVC filters, endpoint filters, `HttpExceptionFilter`, ASP.NET Core extensions and options, `[ProducesEnvelope<T>]` |
| `Pottmayer.Tars.Web.Http.Idempotency.AspNetCore` | Host Integration | `UseTarsIdempotency()`, `[Idempotent]`, `WithIdempotency()`: Idempotency-Key over any `ICacheStore` |
| `Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore` | Host Integration | `UseTarsRateLimiting()`, `[TarsRateLimit]`, `RequireTarsRateLimit()`: rate limits over any `ICacheStore` |
| `Pottmayer.Tars.Web.Http.Health.AspNetCore` | Host Integration | `AddTarsHealthChecks()`, `MapTarsHealthChecks()`: liveness and readiness in health+json |
| `Pottmayer.Tars.Web.Http.OpenApi` | Host Integration | `AddTarsEnvelopeErrors()`: the Problem Details responses in a `Microsoft.AspNetCore.OpenApi` document |

## Quick map

- [http.md](./http.md) - packages, DI, options, appsettings and complete scenarios
- [error-mapping.md](./error-mapping.md) - `IHttpErrorMapper`, messages, `HttpExceptionFilter`
- [response-wrapping.md](./response-wrapping.md) - wrapping in controllers and Minimal APIs
- [result-extensions.md](./result-extensions.md) - `ToActionResult()` (MVC), `ToHttpResult()` (Minimal API) and `WritePaginationHeaders()`
- [idempotency.md](./idempotency.md) - Idempotency-Key: registration, answers, appsettings
- [rate-limiting.md](./rate-limiting.md) - rate limits: registration, policies, answers
- [health.md](./health.md) - health checks: registration, answers, another body
- [openapi.md](./openapi.md) - the envelopes in an OpenAPI document: `[ProducesEnvelope<T>]` and `AddTarsEnvelopeErrors()`
- [../core/localization.md](../core/localization.md) - the message base used by the default mapper

## Minimal registration

```csharp
builder.Services.AddTarsLocalization();
builder.AddTarsWebHttpOptions();
builder.Services.AddTarsDefaultHttpErrorMapper();
builder.Services.AddTarsDefaultWrapDecisionService();
```

For MVC with automatic wrapping:

```csharp
builder.AddTarsWebHttpAspNetCoreOptions();
builder.Services.AddTarsResponseWrapperResultFilter();
builder.Services.AddTarsResponseWrapperMvcOptionsSetup();
builder.Services.AddTarsExceptionFilter();

builder.Services.AddControllers(options =>
{
    options.Filters.AddService<HttpExceptionFilter>();
});
```

For Minimal APIs with per-group wrapping:

```csharp
builder.AddTarsWebHttpAspNetCoreOptions();
builder.Services.AddTarsResponseWrapperEndpointFilter();

var api = app.MapGroup("/api").AddTarsResponseWrapper();
```

## Quick example

```csharp
app.MapGet("/orders/{id:guid}", async (Guid id, IMediator mediator, IHttpErrorMapper mapper) =>
{
    var result = await mediator.Send(new GetOrderQuery(id));
    return result.ToHttpResult(mapper);
});
```

Success response (`200`):

```json
{ "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "status": "pending" }
```

Error response (`404`, `application/problem+json`):

```json
{
  "type": "about:blank",
  "title": "Not Found",
  "status": 404,
  "detail": "Resource not found.",
  "instance": "/orders/3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "code": "Orders.NotFound"
}
```

## Important principles

- Follows [spec/http-responses.md](../../../spec/http-responses.md): the resource itself on success, Problem Details on error.
- No hardcoded messages in the framework: the default mapper uses `IMessageProvider`.
- No DI aggregators: the `AddTars*` methods are granular.
- No forced coupling to MVC: `Web.Http` remains usable outside controllers.
- No universal wrapping in Minimal APIs: endpoints that return `IResult` stay under the control of the `IResult` itself.
