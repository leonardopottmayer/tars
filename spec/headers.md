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

- The client sends a unique value per operation, usually a UUID: `Idempotency-Key: "0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e"`. The quotes of a structured-field string are optional, and surrounding spaces are dropped. A key that is empty or longer than 255 characters: `400`, code `Tars.IdempotencyKeyInvalid`, even where the key is optional.
- **Scope.** A key belongs to the caller: it is kept under `idempotency:<tenant>:<subject>:<key>`, with `-` for a missing tenant or subject. Another user sending the same key never reaches the first one's response.
- **Fingerprint.** The lowercase hex SHA-256 of `METHOD\ntarget\n` followed by the body bytes, where the target is the path and query as received. The same key on another endpoint or with another body is a different request.
- **First request.** The server claims the key atomically, as in progress, then runs the operation. Two requests with the same key at the same time: one runs, the other gets `409`, code `Tars.IdempotencyInProgress`. The claim expires on its own (1 minute by default), so a process that dies mid-request does not hold the key forever.
- **What is kept.** A `2xx` or `4xx` answer is kept with its status, body, `Content-Type` and `Location`, for a configured window (24 hours by default). A `5xx`, a `429` or an exception releases the key: the failure may be transient, and the retry runs the operation again.
- **Retry.** The same key with the same fingerprint gets the kept response again, without running the operation, with `Idempotent-Replayed: true`. The same key with another fingerprint, kept or in progress: `422`, code `Tars.IdempotencyKeyReused`.
- An endpoint that requires the header and doesn't get it: `400`, code `Tars.IdempotencyKeyMissing`. Where the key is optional, a request without it runs as usual.

Which endpoints require it, honour it or ignore it is configured per endpoint.

Vectors: [`conformance/idempotency.json`](conformance/idempotency.json).

## Rate limits

When a request is rate limited, the answer is `429` with `Retry-After` (seconds) and a Problem Details body with code `Tars.RateLimited`. Responses also carry the `RateLimit-Policy` and `RateLimit` fields of the IETF draft `draft-ietf-httpapi-ratelimit-headers`, so a client can slow down before it's refused. The exact field syntax is pinned to the draft revision current when this is implemented.

## Pagination

`X-Pagination-Page`, `X-Pagination-PageSize`, `X-Pagination-TotalCount`, `X-Pagination-TotalPages`: see [HTTP responses](http-responses.md#pagination).
