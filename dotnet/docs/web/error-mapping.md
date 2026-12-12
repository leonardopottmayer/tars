# Error Mapping

Every error leaves a Tars service as **Problem Details** (RFC 9457) with the spec's extensions, for
every status, 401 and 403 included. The contract lives in
[spec/http-responses.md](../../../spec/http-responses.md); this page is how the .NET packages produce it.

```http
HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "The order is invalid.",
  "instance": "/orders",
  "code": "Orders.InvalidOrder",
  "errors": [
    { "pointer": "#/quantity", "detail": "Quantity must be greater than zero." }
  ],
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

## `IHttpErrorMapper`

The mapper turns an `Error` or an `Exception` into an `HttpProblem`:

```csharp
public interface IHttpErrorMapper
{
    int MapToStatusCode(ErrorType errorType);
    HttpProblem Map(Error error);
    HttpProblem Map(Exception exception);
}
```

`HttpProblem` (in `Pottmayer.Tars.Web.Http.Abstractions`) is the body itself: `Type`, `Title`,
`Status`, `Detail`, `Instance`, `Code`, `Errors` (`HttpProblemError(Pointer, Detail, Code?)`) and
`TraceId`. It is written with `Content-Type: application/problem+json`, and empty optional members
are left out.

## Default mapping

`DefaultHttpErrorMapper` follows the spec:

| `ErrorType` | Status | Code when `Error.Code` is empty |
|---|---|---|
| `Validation` | `400` | `Tars.Validation` |
| `Unauthorized` | `401` | `Tars.Unauthorized` |
| `Forbidden` | `403` | `Tars.Forbidden` |
| `NotFound` | `404` | `Tars.NotFound` |
| `Conflict` | `409` | `Tars.Conflict` |
| `Business` | `422` | `Tars.Business` |
| others | `500` | `Tars.InternalServerError` |

- `type` is `about:blank` and `title` is the status reason phrase.
- `code` is `Error.Code`. Use the spec's `Area.Name` format (`Orders.InvalidOrder`); clients branch on it.
- `detail` is `Error.Message`, or, when empty, a localized default resolved by `IMessageProvider`.
- A `Validation` error's `Metadata` becomes `errors`: each key is turned into a JSON Pointer
  (`Items[0].Name` → `#/items/0/name`) and each value into its `detail`.
- An exception becomes a `500` with `Tars.InternalServerError`; its message never leaves the service.

The framework's codes are in `TarsErrorCodes`.

Tars default messages:

| Key | EN | PT-BR |
|---|---|---|
| `tars.http.not_found` | `Resource not found.` | `Recurso não encontrado.` |
| `tars.http.validation` | `One or more validation errors occurred.` | `Um ou mais erros de validação ocorreram.` |
| `tars.http.bad_request` | `Invalid request.` | `Requisição inválida.` |
| `tars.http.conflict` | `A conflict occurred.` | `Um conflito ocorreu.` |
| `tars.http.unauthorized` | `Authentication required.` | `Autenticação necessária.` |
| `tars.http.forbidden` | `Access denied.` | `Acesso negado.` |
| `tars.http.internal_server_error` | `An unexpected error occurred.` | `Ocorreu um erro inesperado.` |

They are added in memory by `AddTarsDefaultHttpErrorMapper()`.

Producing a validation error with field errors:

```csharp
return Result<OrderDto>.Failure(Error.Validation(
    "Orders.InvalidOrder",
    "The order is invalid.",
    new Dictionary<string, object?>
    {
        ["quantity"] = "Quantity must be greater than zero.",
        ["customerId"] = "Customer not found."
    }));
```

## Where Problem Details come from

| Source | How |
|---|---|
| a failed `Result` | `ToActionResult()` / `ToHttpResult()` return an `HttpProblemResult` (see [result-extensions.md](./result-extensions.md)) |
| an exception in an MVC action | `HttpExceptionFilter`: an `IExpectedException` by its first error, anything else as a `500` |
| an invalid model state (`[ApiController]`) | `AddTarsValidationProblemResponse()`: `400`, `Tars.Validation`, one `errors` entry per message |
| `UseExceptionHandler` / `UseStatusCodePages` | `AddTarsProblemDetails()`: adds `code` from the status and `traceId` |
| JwtBearer challenge / forbid | `ConfigureTarsIdentityProblemResponses()` (below) |
| Identity endpoints | answer `400 Tars.Validation` and `401 Tars.Unauthorized` |

`HttpProblemResult` works as an MVC action result and as a minimal API result. When it runs it
fills `instance` with the request path and, when `Tars:Web:Http:IncludeTraceId` is on, `traceId`
with the W3C trace id of the request.

## Auth challenge/forbidden responses (401/403)

When the **authentication middleware** rejects a request (missing or invalid token, or a user
lacking a policy), JwtBearer short-circuits with a bodiless `401`/`403` before the action runs.
`Pottmayer.Tars.Security.Identity.AspNetCore` wires JwtBearer's `OnChallenge`/`OnForbidden` to
answer with Problem Details built by the registered `IHttpErrorMapper`:

```csharp
builder.Services.AddAuthentication()
    .AddJwtBearer(options =>
    {
        options.ConfigureTarsIdentityJwtBearerEvents();
        options.ConfigureTarsIdentityProblemResponses(
            unauthorizedError: Error.Unauthorized("Auth.NotAuthenticated", "Authentication required."),
            forbiddenError:    Error.Forbidden("Auth.AccessDenied", "Access denied."));
    });
```

Both arguments are optional; they default to `Tars.Unauthorized` and `Tars.Forbidden` with the
localized default message. The helper keeps any handler already set on `JwtBearerEvents`, calls
`HandleResponse()` on the challenge, and writes nothing if the response has started.

## Custom mapper

Replace the mapper to change a status, point `type` at your own error pages, or localize by code:

```csharp
public sealed class AppHttpErrorMapper(IMessageProvider messages) : IHttpErrorMapper
{
    private readonly DefaultHttpErrorMapper _default = new(messages);

    public int MapToStatusCode(ErrorType errorType) => _default.MapToStatusCode(errorType);

    public HttpProblem Map(Error error)
    {
        var problem = _default.Map(error);
        return new HttpProblem
        {
            Type   = $"https://docs.example.com/errors/{problem.Code}",
            Title  = problem.Title,
            Status = problem.Status,
            Detail = messages.Get($"app.errors.{error.Code}", fallback: problem.Detail),
            Code   = problem.Code,
            Errors = problem.Errors
        };
    }

    public HttpProblem Map(Exception exception) => _default.Map(exception);
}

builder.Services.AddTarsLocalization();
builder.Services.AddTarsHttpErrorMapper<AppHttpErrorMapper>();
```

## Overriding only the Tars messages

```csharp
builder.Services.AddTarsLocalization();

builder.Services.AddTarsMessageSource(new InMemoryMessageSource(
    new Dictionary<string, IDictionary<string, string>>
    {
        ["pt-BR"] = new Dictionary<string, string>
        {
            ["tars.http.not_found"] = "Registro não localizado.",
            ["tars.http.validation"] = "Existem erros de validação na requisição."
        }
    }));

builder.Services.AddTarsDefaultHttpErrorMapper();
```

Sources are queried in registration order, so the override can come before other application sources.
