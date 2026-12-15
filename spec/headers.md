# Headers (v1, draft)

HTTP headers every Tars service reads and writes the same way, so a request can be followed across services and the tenant and credentials mean the same thing everywhere.

## Tracing and correlation

| Header | Direction | Rule |
|---|---|---|
| `traceparent`, `tracestate` | in and out | W3C Trace Context, handled by OpenTelemetry. A service continues the incoming trace and propagates it on every outgoing call. |
| `X-Correlation-ID` | in and out | The id that ties logs together. A service takes it from the request; if absent, uses the current trace id; if there is no trace, generates one. It echoes the value on the response, sends it on outgoing calls and puts it on published events (`correlationid`, see [events](events.md)). |

In logs and spans the correlation id is the property `CorrelationId`.

Keeping both is deliberate (D5): the trace id is lost wherever a trace isn't propagated (a queue hop without instrumentation, a browser, a third-party system); the correlation id survives those hops and is easy to type into a log search.

## Tenant

| Header | Rule |
|---|---|
| `X-Tenant-Key` | The tenant key of the request, when the application resolves the tenant by header. |

When the tenant comes from the token, the claim is `tenant_key` (see [tokens](tokens.md)). A service that resolves the tenant passes it on outgoing calls in `X-Tenant-Key` and on events in `tenantkey`.

A service resolves the tenant from the sources it is configured to read: the `tenant_key` claim, `X-Tenant-Key`, the subdomain (the one label in front of the application's base domain, the host compared without its port and in lowercase: with `app.example.com`, `acme.app.example.com` is `acme`, and `app.example.com` or `x.acme.app.example.com` names none), or its own. Every source is read, and every one that names a tenant must name the same one:

- No source names one: the request has no tenant. An endpoint that needs one answers `400`, code `Tars.TenantRequired`.
- Two sources name different tenants (the token says `acme`, `X-Tenant-Key` says `globex`): `403`, code `Tars.TenantMismatch`, before any handler runs. A signed-in user can't reach another tenant by changing a header.

Vectors: [`conformance/tenant-resolution.json`](conformance/tenant-resolution.json).

## Credentials

| Header | Rule |
|---|---|
| `Authorization: Bearer <token>` | The access token. |
| `X-Api-Key` | An API key, for machine clients. A request with an API key does only what the key's owner holds **and** the key lists. |
| `X-Refresh-Token` | The refresh token, for clients that can't use cookies, on the refresh and sign-out endpoints only. |

## Idempotency

`Idempotency-Key` (IETF draft `draft-ietf-httpapi-idempotency-key-header`) makes it safe to retry a `POST` or `PATCH` after a timeout without doing the work twice.

- The client sends a unique value per operation, usually a UUID: `Idempotency-Key: "0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e"`.
- The server stores the key with a fingerprint of the request and the response it gave. A retry with the same key and the same request gets the stored response again, without running the operation.
- The same key with a different request: `422`, code `Tars.IdempotencyKeyReused`.
- The same key while the first request is still running: `409`, code `Tars.IdempotencyInProgress`.
- An endpoint that requires the header and doesn't get it: `400`, code `Tars.IdempotencyKeyMissing`.
- Keys expire after a configured window (24 hours by default).

Which endpoints require it, honour it or ignore it is configured per endpoint.

## Rate limits

When a request is rate limited, the answer is `429` with `Retry-After` (seconds) and a Problem Details body with code `Tars.RateLimited`. Responses also carry the `RateLimit-Policy` and `RateLimit` fields of the IETF draft `draft-ietf-httpapi-ratelimit-headers`, so a client can slow down before it's refused. The exact field syntax is pinned to the draft revision current when this is implemented.

## Pagination

`X-Pagination-Page`, `X-Pagination-PageSize`, `X-Pagination-TotalCount`, `X-Pagination-TotalPages`: see [HTTP responses](http-responses.md#pagination).
