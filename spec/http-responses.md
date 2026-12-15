# HTTP responses and errors (v1)

How a Tars service answers over HTTP, so one frontend interceptor or one generated client handles every service, whatever its language. Errors follow RFC 9457 (Problem Details for HTTP APIs); values follow the [JSON](json.md) contract.

## Success

The status code says it worked; the body is the resource itself, with no envelope:

| Outcome | Status | Body |
|---|---|---|
| read or update with a result | `200` | the resource or the list |
| created | `201`, with `Location` when the resource has a URL | the created resource |
| nothing to return | `204` | none |

```json
{ "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "status": "pending", "total": "149.90" }
```

A Tars implementation still offers a response envelope as an option, for applications that want one; it isn't the default.

## Errors: Problem Details

Every error, for every status, 401 and 403 included, is answered with `Content-Type: application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "The order is invalid.",
  "instance": "/orders",
  "code": "Orders.InvalidOrder",
  "errors": [
    { "pointer": "#/quantity", "detail": "Quantity must be greater than zero.", "code": "Orders.QuantityNotPositive" },
    { "pointer": "#/customerId", "detail": "Customer not found." }
  ],
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

| Member | Source | Required | Notes |
|---|---|---|---|
| `type` | RFC 9457 | yes | `about:blank` by default; an application may point it at a page that documents the error |
| `title` | RFC 9457 | yes | with `about:blank`, the status reason phrase |
| `status` | RFC 9457 | yes | same as the response status |
| `detail` | RFC 9457 | no | human-readable, may be localized from `Accept-Language`; never exception details |
| `instance` | RFC 9457 | no | the request path |
| `code` | extension | yes | machine-readable, see [error codes](#error-codes); clients branch on this, never on text |
| `errors` | extension | no | validation errors: `pointer` (JSON Pointer to the field in the request body, as a URI fragment), `detail`, optional `code` |
| `traceId` | extension | no | W3C trace id of the request, when the service is configured to include it |

## Error types and status codes

Every error carries one type. The type alone decides the status code:

| Type | Status |
|---|---|
| `validation` | 400 |
| `unauthorized` | 401 |
| `forbidden` | 403 |
| `not-found` | 404 |
| `conflict` | 409 |
| `business` | 422 |
| `unexpected` | 500 |

Vectors: [`conformance/http-error-status.json`](conformance/http-error-status.json).

## Error codes

A code is two or more PascalCase segments separated by dots, `Area.Name`: matches `^[A-Z][A-Za-z0-9]*(\.[A-Z][A-Za-z0-9]*)+$`. The area is the module or the library that raises it: `Accounts.NotFound`, `Auth.NotAuthenticated`.

The framework's own codes are in the `Tars` area:

| Code | When |
|---|---|
| `Tars.InternalServerError` | an unhandled exception |
| `Tars.Validation` | a validation failure with no more specific code |
| `Tars.Unauthorized` | authentication required or invalid, with no more specific code |
| `Tars.Forbidden` | authenticated but not allowed, with no more specific code |
| `Tars.NotFound` | no route or resource, with no more specific code |
| `Tars.Conflict` | a conflict, with no more specific code |
| `Tars.Business` | a business rule refused the request, with no more specific code |
| `Tars.HttpError` | any other status the framework answers by itself (405, 415, ...) |
| `Tars.PermissionDenied` | the subject does not hold the permission the endpoint requires (403) |
| `Tars.FeatureDisabled` | the endpoint sits behind a feature flag that is off (404) |
| `Tars.TenantRequired` | the endpoint needs a tenant and the request names none (400, see [headers](headers.md#tenant)) |
| `Tars.TenantMismatch` | the request's sources name different tenants (403, see [headers](headers.md#tenant)) |
| `Tars.RateLimited` | too many requests (see [headers](headers.md#rate-limits)) |
| `Tars.IdempotencyKeyMissing`, `Tars.IdempotencyKeyInvalid`, `Tars.IdempotencyKeyReused`, `Tars.IdempotencyInProgress` | see [headers](headers.md#idempotency) |

Vectors: [`conformance/error-codes.json`](conformance/error-codes.json).

## Pagination

A paginated list returns the items as the body (a JSON array) and the counts in response headers:

| Header | Value |
|---|---|
| `X-Pagination-Page` | current page, starting at 1 |
| `X-Pagination-PageSize` | items per page |
| `X-Pagination-TotalCount` | items in all pages |
| `X-Pagination-TotalPages` | number of pages |

Browsers only expose these headers to scripts when the service lists them in `Access-Control-Expose-Headers`.

## Customizing

The error mapping (type to status, exception to error), the `type` URIs, the extension members and the envelope option are all replaceable by the application.
