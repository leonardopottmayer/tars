# Web.Http - OpenAPI

Describes the Tars responses in an OpenAPI document built by `Microsoft.AspNetCore.OpenApi`, so the
document says what the API actually answers: `HttpProblem` (`application/problem+json`) on error, and
`HttpResponse<T>` on success when the application uses the envelope.

## Pieces

| Piece | Package | What it does |
|---|---|---|
| `[ProducesEnvelope<T>]` | `Pottmayer.Tars.Web.Http.AspNetCore` | Declares the success envelope `HttpResponse<T>` of an action (status 200 by default) |
| `AddTarsEnvelopeErrors()` | `Pottmayer.Tars.Web.Http.OpenApi` | Adds the Problem Details responses the error mapper can produce to every operation |
| `AddTarsJsonSchemas()` | `Pottmayer.Tars.Web.Http.OpenApi` | Describes `decimal` and `long` as strings with their pattern, and `TimeSpan` as a `duration` string |

`ProducesEnvelope` lives next to `ToActionResult()` and only needs MVC. `AddTarsEnvelopeErrors()` sits
in its own package because it depends on `Microsoft.AspNetCore.OpenApi`, which an app without OpenAPI
should not pull.

## Success: `[ProducesEnvelope<T>]`

Only for applications that turn the envelope on (`Tars:Web:Http:UseEnvelope`). Without it, declare
the resource type as usual (`[ProducesResponseType<OrderDto>(200)]`).

```csharp
[HttpGet("{id:guid}")]
[ProducesEnvelope<OrderDto>]
public async Task<IActionResult> GetAsync(Guid id, CancellationToken ct) =>
    (await sender.Send(new GetOrderQuery(id), ct)).ToActionResult(errorMapper);
```

It is a `ProducesResponseTypeAttribute` for `typeof(HttpResponse<OrderDto>)`, so ApiExplorer, and
any generator built on it, reads it with no extra wiring. Pass another status when the action answers
with one (`[ProducesEnvelope<OrderDto>(201)]`).

Endpoints that return a file or a stream are not wrapped, so they declare their real type with a plain
`[ProducesResponseType]`. Minimal APIs use `.Produces<HttpResponse<OrderDto>>()`.

## Errors: `AddTarsEnvelopeErrors()`

```csharp
builder.Services.AddTarsDefaultHttpErrorMapper();
builder.Services.AddOpenApi(options => options.AddTarsEnvelopeErrors());
```

A document transformer that:

1. Asks the registered `IHttpErrorMapper` for the status code of every `ErrorType`. With
   `DefaultHttpErrorMapper` that is `400`, `401`, `403`, `404`, `409`, `422` and `500`; a custom
   mapper changes the list by itself.
2. Adds the `HttpProblem` schema to the document's components once.
3. On every operation, adds a response for each of those codes pointing at that schema, as `application/problem+json`. A code the
   operation already declares (with `[ProducesResponseType]`, for example) is kept as it is.

Every code goes on every operation: the transformer cannot know which errors an action really returns.
Listing one it never returns is harmless; a missing one is what misleads a client. Codes that do not
come from the mapper (`429` from a rate limiter, for example) are the application's to add.

It needs an `IHttpErrorMapper` in the container.

## JSON conventions: `AddTarsJsonSchemas()`

```csharp
builder.Services.AddTarsJsonConventions();
builder.Services.AddOpenApi(options => options.AddTarsJsonSchemas());
```

A schema transformer that matches the document to the bodies `AddTarsJsonConventions()` writes:
`decimal` becomes `type: string` with the spec's decimal pattern, `long` becomes `type: string`,
`format: int64`, and `TimeSpan` becomes `type: string`, `format: duration`. Enums need nothing: the
generator already reads the enum converter. See [JSON conventions](../core/json.md).

## What it does not do

- Generate the document, choose routes or screens (Swagger UI, Scalar): that is the application's.
- Security schemes: authentication is configured by the application.
- Infer the success type from the action's code: `[ProducesEnvelope<T>]` states it.
