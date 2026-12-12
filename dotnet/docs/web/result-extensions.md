# Result Extensions and Pagination

`ResultHttpExtensions` converts `Result` / `Result<T>` into an HTTP response, the same way for both
stacks:

- `ToActionResult()` → `IActionResult`, for **MVC controllers**.
- `ToHttpResult()` → `IResult`, for **Minimal APIs**.

```csharp
public static IActionResult ToActionResult<T>(this Result<T> result, IHttpErrorMapper mapper) where T : notnull;
public static IActionResult ToActionResult(this Result result, IHttpErrorMapper mapper);
public static IResult ToHttpResult<T>(this Result<T> result, IHttpErrorMapper mapper) where T : notnull;
public static IResult ToHttpResult(this Result result, IHttpErrorMapper mapper);
```

## Success

The body is the value itself, with no envelope, as the [spec](../../../spec/http-responses.md#success) asks:

| Result | Response |
|---|---|
| `Result<T>.Success(value)` | `200` with `value` |
| `Result.Success()` | `204`, no body |

```json
{ "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "status": "pending" }
```

When the application turns the envelope on (`Tars:Web:Http:UseEnvelope`), the response wrapper
filters add it afterwards; see [response-wrapping.md](./response-wrapping.md).

## Failure

The first error of `result.Errors` decides the response: its status comes from
`mapper.MapToStatusCode(error.Type)` and its body from `mapper.Map(error)`, returned as an
`HttpProblemResult` that writes `application/problem+json`, **401 and 403 included**:

```json
{
  "type": "about:blank",
  "title": "Not Found",
  "status": 404,
  "detail": "Resource not found.",
  "instance": "/api/v1/orders/3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "code": "Orders.NotFound"
}
```

`instance` is the request path; `traceId` is added when `Tars:Web:Http:IncludeTraceId` is on. A
failure with no errors is answered as a `500` with `Tars.InternalServerError`. See
[error-mapping.md](./error-mapping.md) for the mapping itself.

## Examples

```csharp
[ApiController]
[Route("api/v1/orders")]
public sealed class OrdersController(ISender sender, IHttpErrorMapper errorMapper) : ControllerBase
{
    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Get(Guid id, CancellationToken ct)
        => (await sender.Send(new GetOrderQuery(id), ct)).ToActionResult(errorMapper);
}
```

```csharp
app.MapPost("/orders", async (CreateOrderRequest request, IMediator mediator, IHttpErrorMapper mapper) =>
    (await mediator.Send(new CreateOrderCommand(request))).ToHttpResult(mapper));
```

For auth failures raised by the middleware before the action runs, see
[error-mapping.md](./error-mapping.md#auth-challengeforbidden-responses-401403).

## HTTP pagination

`PaginationExtensions.WritePaginationHeaders()` writes:

- `X-Pagination-Page`
- `X-Pagination-PageSize`
- `X-Pagination-TotalCount`
- `X-Pagination-TotalPages`

The method expects any object that implements `IPaginationInfo`.

### Paginated DTO example

```csharp
public sealed record OrdersPageDto(
    IReadOnlyList<OrderDto> Items,
    int Page,
    int PageSize,
    long TotalCount,
    int TotalPages) : IPaginationInfo;
```

### Minimal API example

```csharp
app.MapGet("/orders", async (HttpContext http, IMediator mediator) =>
{
    var page = await mediator.Send(new ListOrdersQuery(page: 1, pageSize: 20));
    http.Response.WritePaginationHeaders(page);
    return page.Items;
});
```

The items are the body (a JSON array) and the page metadata goes in the headers. Browsers only
expose these headers to scripts when CORS lists them in `Access-Control-Expose-Headers`.

### Controller example

```csharp
[HttpGet]
public async Task<IActionResult> GetOrders()
{
    var page = await _mediator.Send(new ListOrdersQuery(page: 1, pageSize: 20));
    Response.WritePaginationHeaders(page);
    return Ok(page.Items);
}
```

## When to use each strategy

- Use `ToHttpResult()` when the endpoint already works naturally with `Result`/`Result<T>`.
- Use `WritePaginationHeaders()` when the page metadata needs to go into headers, regardless of the body.
- Combine the two only when it makes sense for the endpoint; they solve different concerns.
