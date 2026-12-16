# Headers (v1, draft)

HTTP headers every Tars service reads and writes the same way, so a request can be followed across services and the tenant and credentials mean the same thing everywhere.

## Tracing and correlation

| Header | Direction | Rule |
|---|---|---|
| `traceparent`, `tracestate` | in and out | W3C Trace Context, handled by OpenTelemetry. A service continues the incoming trace and propagates it on every outgoing call. |
| `X-Correlation-ID` | in and out | The id that ties logs together. A service takes it from the request; if absent, uses the current trace id; if there is no trace, generates one. It echoes the value on the response, sends it on outgoing calls and puts it on published events (`correlationid`, see [events](events.md)). |

In logs and spans the correlation id is the attribute `tars.correlation_id`: lowercase and namespaced, as the OpenTelemetry semantic conventions name attributes outside their registry.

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

The fields are those of the IETF draft `draft-ietf-httpapi-ratelimit-headers`, revision **-12** (November 2026).

- **Policies.** An application declares named policies: a quota `q` of requests per window of `w` seconds (both whole and positive). A name is lowercase letters, digits and hyphens, starting with a letter (`default`, `login`, `api-v2`). An endpoint names the policy it is under; an endpoint without one is not limited.
- **Window.** A fixed window aligned on the clock: the window of a moment starts at the Unix second that is the largest multiple of `w` not after it, and ends `w` seconds later. Every instance computes the same window, so a shared counter works across them.
- **Partition.** Who counts together. By default `<tenant>:user:<subject>` for a signed-in caller and `<tenant>:ip:<address>` for an anonymous one, with `-` for a missing tenant or address; an application may give a policy its own partition. The address is the client's as the server sees it: behind a proxy, the application configures forwarded headers.
- **Counting.** Each request adds one to the counter `ratelimit:<policy>:<partition>:<windowStart>`, atomically, and the counter expires with its window. The request whose count goes past `q` is refused.
- **Fields.** Every answer of a limited endpoint, refused or not, carries `RateLimit-Policy: "<policy>";q=<q>;w=<w>` and `RateLimit: "<policy>";a=<available>;w=<reset>`, where `available` is `q` minus the count, never below 0, and `reset` the whole seconds left in the window, rounded up.
- **Refusal.** `429`, code `Tars.RateLimited`, with `Retry-After: <reset>`.
- **Counter unavailable.** When the counter can't be reached (the cache is down), the request goes through without the fields and the failure is logged: an outage of the cache does not take the API down.

Vectors: [`conformance/rate-limits.json`](conformance/rate-limits.json).

## Pagination

`X-Pagination-Page`, `X-Pagination-PageSize`, `X-Pagination-TotalCount`, `X-Pagination-TotalPages`: see [HTTP responses](http-responses.md#pagination).
