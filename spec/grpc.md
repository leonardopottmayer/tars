# gRPC (v1, draft)

How Tars services call each other over [gRPC](https://grpc.io/docs/guides/), so a failure raised in one implementation
arrives in the other with the same error code, and a call carries the same correlation, tenant and credentials an HTTP
request does. The messages and services themselves are the application's `.proto` files.

## Metadata

The [headers](headers.md) contract, as gRPC metadata (lowercase keys):

| Key | Rule |
|---|---|
| `traceparent`, `tracestate` | W3C Trace Context, handled by OpenTelemetry |
| `x-correlation-id` | as `X-Correlation-ID`: taken from the call, else the trace id, else generated; sent on every outgoing call |
| `x-tenant-key` | the tenant, resolved as [headers](headers.md#tenant) says from this key and the token's `tenant_key`; sources that disagree fail with `PERMISSION_DENIED`, code `Tars.TenantMismatch` |
| `authorization` | `Bearer <access token>`, verified as [tokens](tokens.md) says |
| `x-api-key` | an API key, as over HTTP |

A server runs each call with the user, the tenant and the correlation id of its metadata as the current ones, as it
runs an HTTP request. A client sends the current correlation id and tenant on every call, and a token when the
application gives it one.

## Errors

A failure is answered with a gRPC status, and with the Tars error inside the rich error model
([`google.rpc.Status`](https://cloud.google.com/apis/design/errors#error_model)) in the `grpc-status-details-bin`
trailer.

### The status code

The error becomes the Problem Details body it would be over HTTP ([HTTP responses](http-responses.md)); its `status`
decides the gRPC code:

| HTTP status | gRPC code |
|---|---|
| 400 | `INVALID_ARGUMENT` (3) |
| 401 | `UNAUTHENTICATED` (16) |
| 403 | `PERMISSION_DENIED` (7) |
| 404 | `NOT_FOUND` (5) |
| 409 | `ALREADY_EXISTS` (6) |
| 422 | `FAILED_PRECONDITION` (9) |
| 429 | `RESOURCE_EXHAUSTED` (8) |
| 503 | `UNAVAILABLE` (14) |
| any other 5xx | `INTERNAL` (13) |
| any other | `UNKNOWN` (2) |

The status message (`grpc-message`) is the problem's `detail`, or its `title` when it has none. An unexpected failure
reveals nothing, as over HTTP.

### The details

`grpc-status-details-bin` holds a `google.rpc.Status` with the same `code` and `message`, and in `details`:

1. A [`google.rpc.ErrorInfo`](https://github.com/googleapis/googleapis/blob/master/google/rpc/error_details.proto) with
   `reason` = the Tars error code (`Orders.NotFound`) and `domain` = `tars`. Always present.
2. A `google.rpc.BadRequest`, only when the problem has `errors`: one `field_violations` entry per error, with
   `field` = its `pointer` (`#/items/0/sku`), `description` = its `detail`, and `reason` = its `code` when it has one.

Each detail is a `google.protobuf.Any` with the `type.googleapis.com/` URL of its message. Fields are written in field
number order, so the bytes are the same in every implementation.

### Reading a failure

A client turns a status back into a Tars error:

- **code**: the `reason` of the first `ErrorInfo` whose domain is `tars`; without one, the framework code of the type
  below (`Tars.NotFound`, ...; `Tars.InternalServerError` for unexpected).
- **type**, from the gRPC code:

| gRPC code | Type |
|---|---|
| `INVALID_ARGUMENT`, `OUT_OF_RANGE` | `validation` |
| `UNAUTHENTICATED` | `unauthorized` |
| `PERMISSION_DENIED` | `forbidden` |
| `NOT_FOUND` | `not-found` |
| `ALREADY_EXISTS`, `ABORTED` | `conflict` |
| `FAILED_PRECONDITION` | `business` |
| any other | `unexpected` |

- **detail**: the status message.
- **errors**: from the `BadRequest`, when there is one: `pointer` = `field`, `detail` = `description`, `code` =
  `reason` when not empty.

Vectors: [`conformance/grpc.json`](conformance/grpc.json).

## Authorization

A method declares the permission it requires, as an HTTP endpoint does ([permissions](permissions.md)). A call without
a user fails with `UNAUTHENTICATED` (`Tars.Unauthorized`); a user without the permission, with `PERMISSION_DENIED`
(`Tars.PermissionDenied`).

## Customizing

The error mapping, the domain and the metadata keys are replaceable by the application, as over HTTP.
