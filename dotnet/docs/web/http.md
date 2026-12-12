# Web.Http - Packages, DI and configuration

## Packages

### `Pottmayer.Tars.Web.Http.Abstractions`

Pure contracts, with no dependency on ASP.NET Core.

| Type | Role |
|---|---|
| `IHttpResponse` | base envelope with `Success` (optional envelope) |
| `IHttpResponse<T>` | success envelope with `Data` (optional envelope) |
| `HttpProblem` | the error body: RFC 9457 Problem Details with `code`, `errors` and `traceId` |
| `HttpProblemError` | one field error: `pointer`, `detail`, optional `code` |
| `TarsErrorCodes` | the framework's own error codes (`Tars.*`) |
| `IHttpErrorMapper` | maps `Error`/`Exception` to an `HttpProblem` |
| `IPaginationInfo` | metadata for pagination headers |
| `IWrapDecisionService` | decides whether a response should be wrapped |
| `WrapDecisionContext` | context for the wrapping decision |
| `ControllersWrappingMode` | `WrapAll` or `WrapNone` |

### `Pottmayer.Tars.Web.Http`

Runtime implementations, still with no dependency on ASP.NET Core.

| Type | Role |
|---|---|
| `HttpResponse<T>` | success envelope with `Success`, `Data` and optional `TraceId` (when `UseEnvelope` is on) |
| `DefaultHttpErrorMapper` | default mapper based on `ErrorType` and `IMessageProvider` |
| `WrapDecisionService` | default rule for when to wrap |
| `WebHttpOptions` | core options (`UseEnvelope`, `IncludeTraceId`) |

### `Pottmayer.Tars.Web.Http.AspNetCore`

HTTP-host-specific integration.

| Type | Role |
|---|---|
| `HttpProblemResult` | writes an `HttpProblem` as `application/problem+json`; MVC and Minimal APIs |
| `HttpExceptionFilter` | MVC filter for expected and unexpected exceptions |
| `ResponseWrapperResultFilter` | MVC filter that wraps `ObjectResult`, `EmptyResult` and `NoContentResult` |
| `ResponseWrapperEndpointFilter` | endpoint filter for Minimal APIs |
| `ResponseWrapperMvcOptionsSetup` | registers the MVC filter globally via `IConfigureOptions<MvcOptions>` |
| `[EnableResponseWrapper]` | opt-in on controllers/actions when the default mode is `WrapNone` |
| `[DisableResponseWrapper]` | opt-out on controllers/actions when the default mode is `WrapAll` |
| `ResultHttpExtensions` | `ToActionResult()` / `ToHttpResult()`: `Result` to a response |
| `ResponseWrapperEndpointExtensions` | `.AddTarsResponseWrapper()` and `.DisableTarsResponseWrapper()` |
| `PaginationExtensions.WritePaginationHeaders()` | writes `X-Pagination-*` to the response |
| `WebHttpAspNetCoreOptions` | host options (`ControllersDefaultMode`, `MinimalApisEnabledByDefault`) |

## Available DI

### Core

Minimal registration:

```csharp
builder.Services.AddTarsLocalization();
builder.AddTarsWebHttpOptions();
builder.Services.AddTarsDefaultHttpErrorMapper();
builder.Services.AddTarsDefaultWrapDecisionService();
```

Methods:

| Method | Role |
|---|---|
| `AddTarsWebHttpOptions(...)` | binds and validates `WebHttpOptions` |
| `AddTarsHttpErrorMapper<TMapper>()` | registers a custom mapper |
| `AddTarsDefaultHttpErrorMapper()` | registers `DefaultHttpErrorMapper` |
| `AddTarsWrapDecisionService<TService>()` | registers a custom wrapping rule |
| `AddTarsDefaultWrapDecisionService()` | registers `WrapDecisionService` |

Important note:

- `AddTarsDefaultHttpErrorMapper()` registers the default Tars messages in memory, but it still depends on `AddTarsLocalization()` for an `IMessageProvider` to exist.

### ASP.NET Core

```csharp
builder.AddTarsWebHttpAspNetCoreOptions();
builder.Services.AddTarsResponseWrapperResultFilter();
builder.Services.AddTarsResponseWrapperMvcOptionsSetup();
builder.Services.AddTarsResponseWrapperEndpointFilter();
builder.Services.AddTarsExceptionFilter();
builder.Services.AddTarsProblemDetails();
builder.Services.AddTarsJsonConventions();
```

Methods:

| Method | Role |
|---|---|
| `AddTarsWebHttpAspNetCoreOptions(...)` | binds and validates `WebHttpAspNetCoreOptions` |
| `AddTarsResponseWrapperResultFilter()` | registers the MVC wrapping filter |
| `AddTarsResponseWrapperMvcOptionsSetup()` | adds the global MVC filter via options |
| `AddTarsResponseWrapperEndpointFilter()` | registers the filter for Minimal APIs |
| `AddTarsExceptionFilter()` | registers `HttpExceptionFilter` in DI |
| `AddTarsProblemDetails()` | customizes `ProblemDetails` with `code` and `traceId` |
| `AddTarsJsonConventions()` | applies the spec's JSON conventions to request and response bodies ([JSON conventions](../core/json.md)) |

To use the global exception filter:

```csharp
builder.Services.AddTarsExceptionFilter();
builder.Services.AddControllers(options =>
{
    options.Filters.AddService<HttpExceptionFilter>();
});
```

## appsettings

Core HTTP options use `Tars:Web:Http`; ASP.NET Core-specific options use
`Tars:Web:Http:AspNetCore`.

```json
{
  "Tars": {
    "Web": {
      "Http": {
        "UseEnvelope": false,
        "ErrorFormat": "ProblemDetails",
        "IncludeTraceId": false,
        "AspNetCore": {
          "ControllersDefaultMode": "WrapAll",
          "MinimalApisEnabledByDefault": false
        }
      }
    }
  }
}
```

| Key | Type | Default | Description |
|---|---|---|---|
| `UseEnvelope` | `bool` | `false` | wraps successful responses in the envelope; errors are always Problem Details |
| `ErrorFormat` | `string` | `"ProblemDetails"` | `ProblemDetails` writes errors as RFC 9457 `application/problem+json`; `Envelope` writes the Tars error envelope (below) |
| `IncludeTraceId` | `bool` | `false` | includes `traceId` in envelopes and Problem Details |
| `AspNetCore:ControllersDefaultMode` | `string` | `"WrapAll"` | `WrapAll` wraps controllers by default; `WrapNone` requires `[EnableResponseWrapper]` |
| `AspNetCore:MinimalApisEnabledByDefault` | `bool` | `false` | endpoints without explicit metadata can be wrapped by the endpoint filter |

Notes:

- `configure` may override values bound from the configuration section.
- If `AddTarsWebHttpOptions()` / `AddTarsWebHttpAspNetCoreOptions()` are never called, resolving
  `IOptions<WebHttpOptions>` / `IOptions<WebHttpAspNetCoreOptions>` does **not** throw — the .NET
  Options pattern falls back to `new WebHttpOptions()` / `new WebHttpAspNetCoreOptions()`, i.e. the
  same defaults shown in the table above (`UseEnvelope: false`, `ControllersDefaultMode: WrapAll`, ...).
  The gotcha is that your `appsettings.json` section is then **silently ignored** — nothing binds it
  — and `ValidateOnStart()` never runs, so a genuinely invalid value (e.g. an undefined
  `ControllersDefaultMode` string) would only surface as unexpected wrapping behavior, not a startup
  error. Always call the options method explicitly if you rely on configuration, even though the
  code-level defaults happen to match.

## Registration scenarios

### 1. Minimal for `ToHttpResult()`

```csharp
builder.Services.AddTarsLocalization();
builder.AddTarsWebHttpOptions();
builder.Services.AddTarsDefaultHttpErrorMapper();
```

Good for Minimal APIs where each endpoint calls `result.ToHttpResult(mapper)`.

### 2. Controllers with automatic wrapping

```csharp
builder.Services.AddTarsLocalization();
builder.AddTarsWebHttpOptions();
builder.AddTarsWebHttpAspNetCoreOptions();
builder.Services.AddTarsDefaultHttpErrorMapper();
builder.Services.AddTarsDefaultWrapDecisionService();
builder.Services.AddTarsResponseWrapperResultFilter();
builder.Services.AddTarsResponseWrapperMvcOptionsSetup();
builder.Services.AddTarsExceptionFilter();

builder.Services.AddControllers(options =>
{
    options.Filters.AddService<HttpExceptionFilter>();
});
```

### 3. Minimal APIs with per-group wrapping

```csharp
builder.Services.AddTarsLocalization();
builder.AddTarsWebHttpOptions();
builder.AddTarsWebHttpAspNetCoreOptions();
builder.Services.AddTarsDefaultWrapDecisionService();
builder.Services.AddTarsResponseWrapperEndpointFilter();

var api = app.MapGroup("/api").AddTarsResponseWrapper();
api.MapGet("/orders", () => new { items = Array.Empty<object>() });
api.MapGet("/health", () => new { ok = true })
   .DisableTarsResponseWrapper();
```

### 4. Minimal APIs with wrapping on by default

```json
{
  "Tars": {
    "Web": {
      "Http": {
        "AspNetCore": {
          "MinimalApisEnabledByDefault": true
        }
      }
    }
  }
}
```

Even with this flag, responses that are already `IResult` remain without additional wrapping.

### 5. Problem Details from the ASP.NET Core pipeline

`AddTarsProblemDetails()` gives the responses ASP.NET Core writes by itself (`UseExceptionHandler`,
`UseStatusCodePages`, `Results.Problem`) the spec's `code` and `traceId`.
`AddTarsValidationProblemResponse()` answers an invalid model state (`[ApiController]`) with
`400 Tars.Validation` and one `errors` entry per message.

```csharp
builder.Services.AddTarsProblemDetails();
builder.Services.AddTarsValidationProblemResponse();

app.MapGet("/problem", () =>
{
    return Results.Problem(
        detail: "A downstream dependency failed.",
        statusCode: 503);
});
```

Error responses are never wrapped, even with `UseEnvelope` on.

With `"ErrorFormat": "Envelope"` the same error, same status, same code and message, is written as the
Tars error envelope instead of Problem Details, for clients that still read it:

```json
{
  "success": false,
  "errorCode": "Admin.RoleNameRequired",
  "errorMessage": "Name is required.",
  "fieldErrors": [{ "code": "items.0.name", "message": "Name is required." }],
  "traceId": null
}
```

A field error's JSON Pointer (`#/items/0/name`) becomes the dotted `code`. The OpenAPI document and
ASP.NET Core's own problem details service (`UseExceptionHandler`, `UseStatusCodePages`) still describe
and write Problem Details; the spec's format is Problem Details, so prefer it for new clients.

### 6. Custom mapper

See [error-mapping.md](./error-mapping.md#custom-mapper).

## Complete `Program.cs` example

```csharp
var builder = WebApplication.CreateBuilder(args);

builder.AddTarsLocalizationAspNetCoreOptions();
builder.AddTarsWebHttpOptions();
builder.AddTarsWebHttpAspNetCoreOptions();

builder.Services.AddTarsLocalization();
builder.Services.AddTarsAspNetCoreStringLocalization();
builder.Services.AddTarsStringLocalizerSource<MyApp.Resources.SharedResource>();
builder.Services.AddTarsDefaultHttpErrorMapper();
builder.Services.AddTarsDefaultWrapDecisionService();
builder.Services.AddTarsResponseWrapperResultFilter();
builder.Services.AddTarsResponseWrapperMvcOptionsSetup();
builder.Services.AddTarsResponseWrapperEndpointFilter();
builder.Services.AddTarsExceptionFilter();

builder.Services.AddControllers(options =>
{
    options.Filters.AddService<HttpExceptionFilter>();
});

var app = builder.Build();

app.UseTarsLocalization();
app.MapControllers();

var api = app.MapGroup("/api");
api.MapGet("/orders/{id:guid}", async (Guid id, IMediator mediator, IHttpErrorMapper mapper) =>
{
    var result = await mediator.Send(new GetOrderQuery(id));
    return result.ToHttpResult(mapper);
});

app.Run();
```

## Choices and trade-offs

- `ToHttpResult()` is good when each endpoint wants to explicitly decide the `IResult`.
- `ResponseWrapperResultFilter` is good when controllers should come out uniform with no repeated code.
- `ResponseWrapperEndpointFilter` is good for Minimal APIs that return simple objects, not `IResult`.
- `AddTarsProblemDetails()` makes ASP.NET Core's own error responses carry the spec's `code` and `traceId`.
