# Tars for Go

The Go side of the Tars ecosystem: one module, `github.com/leonardopottmayer/tars/go`, with one package per family. It
follows the same [spec](../spec/README.md) as [`dotnet/`](../dotnet/README.md) and [`node/`](../node/README.md), and
its tests run the same conformance vectors in [`spec/conformance/`](../spec/conformance), so a Go service reads the
errors, events, tokens and headers of a .NET or Node service, and the other way round.

Everything is plain `net/http` (`http.Handler` middleware), so it works with the standard mux, chi, gorilla and any
router built on `net/http`. There is no container: every family has constructors that take an `Options` struct, and
the application wires them in `main`. Why these choices, and every other one: [DECISIONS.md](DECISIONS.md).

```sh
go get github.com/leonardopottmayer/tars/go@latest
```

## Packages

| Package | What it gives |
|---|---|
| `core` | error types and codes (`Area.PascalCase`), the status of each type, Problem Details (RFC 9457), decimal strings |
| `requestcontext` | the correlation id (`X-Correlation-ID`) and trace id (`traceparent`) on `context.Context`; middleware and an outgoing `http.RoundTripper` |
| `config` | typed configuration from environment variables (`TARS__SECTION__KEY`), validated at startup |
| `observability` | OpenTelemetry traces, metrics and logs from the `OTEL_*` variables, the correlation id on the server span and on every `slog` line as `tars.correlation_id` |
| `web`, `web/openapi` | errors as Problem Details (RFC 9457), the mux's 404/405 as problems, panics as 500, JSON body decoding with field pointers, pagination headers, the optional envelope, the errors in an OpenAPI document |
| `usercontext` | the current user from a verified access token (RFC 9068, ES256, JWKS through OpenID Connect Discovery), middleware answering 401 `invalid_token` |
| `multitenancy` | the tenant on `context.Context`, resolved from the `tenant_key` claim, `X-Tenant-Key` or the subdomain (403 `Tars.TenantMismatch` when they disagree), 400 `Tars.TenantRequired` |
| `messaging` | integration events (names, versions, routing keys), the Tars envelope and CloudEvents formats read by `content-type`, a bus with retries and dead letters carrying the correlation id and tenant, an in-process transport, the AsyncAPI 3.0 document |
| `messaging/rabbitmq` | the RabbitMQ transport (amqp091-go) with the .NET/Node topology and `{queue}.dlq` |
| `messaging/kafka` | the Kafka transport (franz-go), broadcast events only, `{group}.dlq` |
| `data` | the unit of work, the transactional outbox and its relay, the inbox, as ports |
| `data/sqldb` | the unit of work over `database/sql`, the outbox and inbox in the tables shared with .NET and Node (spec/sql) for PostgreSQL, MySQL, SQL Server, SQLite and Oracle, with any driver |
| `data/mongodb` | the unit of work on MongoDB sessions, the outbox and inbox in collections |
| `authorization` | permissions declared in code, roles with allow and deny (spec/permissions.md), a cached check, a feature flag per permission, API keys bounded by what they list, middleware |
| `featureflags` | global switches declared in code with parents, stored overrides behind a cache, an OpenFeature provider, 404 `Tars.FeatureDisabled` middleware |
| `dataprotection` | secrets at rest with AES-256-GCM bound to a context, versioned keys: the format of .NET and Node |
| `signatures` | the signature algorithms of spec/webhooks.md (hmac-sha256, ecdsa-p256-sha256, rsa-pss-sha512, ed25519) and trusted keys by id |
| `httpsignatures` | HTTP Message Signatures (RFC 9421) and Content-Digest (RFC 9530): the signature base, a signer, a verifier |
| `webhooks`, `webhooks/sqlwebhooks` | Standard Webhooks (v1, v2a) and the RFC 9421 webhook profile, a dispatcher with the spec's retry schedule, a receiver that drops duplicates, the endpoint and message tables shared with .NET and Node |
| `identity` | access token issuing (ES256 with JWKS and discovery, or HS256), refresh tokens with rotation and reuse detection, magic links, revocation, the sign-in endpoints |
| `identityprovider` | the OAuth 2.1 / OpenID Connect provider (code + PKCE, PAR, refresh, client credentials, device flow, token exchange, introspection, revocation, registration, Client ID Metadata Documents, DPoP, mTLS, interactions) over a store port, and its rules |
| `saml` | the SAML 2.0 identity provider over the OpenID Connect provider, and AuthnRequest reading; `saml/xmldsig` is the XML signature adapter (goxmldsig) |
| `scim` | SCIM 2.0: filters, matching, PatchOp and the `/scim/v2` endpoints over the application's stores |
| `passkeys` | WebAuthn registration and sign-in with discoverable passkeys (go-webauthn), single-use ceremonies, clone detection |
| `totp` | two-factor sign-in with an authenticator app (RFC 6238): enrollment URI, drift, no replay, recovery codes |
| `email` | e-mail through SMTP (`net/smtp`, STARTTLS or implicit TLS) or a logging sender |
| `telegram` | the Telegram Bot API for named bots: messages with inline buttons, voice notes, polling, webhooks with the secret token, downloads, errors that say whether to retry |
| `realtime`, `realtime/redis` | Server-Sent Events and WebSocket (`tars.v1`, coder/websocket): targets by tenant, user, group and connection, replay from `Last-Event-ID`, client requests with `tars.ack`/`tars.error`, a Redis pub/sub backplane shared with .NET and Node |
| `ai`, `ai/gemini`, `ai/mcp` | Chat and speech ports, the Gemini adapter (REST, no SDK), and tool permissions and Tars errors on the MCP Go SDK |
| `tarsgrpc` | gRPC on grpc-go (spec/grpc.md): Tars errors as statuses with `ErrorInfo` and `BadRequest` details and back, server and client interceptors carrying the correlation id, tenant and user, permissions per method |
| `health` | `/health/live` and `/health/ready`: checks in parallel with a timeout, `application/health+json`, 200 or 503 |
| `ratelimit` | named policies over fixed windows, counters in the shared cache, the `RateLimit-Policy` and `RateLimit` fields, 429 `Tars.RateLimited` |
| `idempotency` | `Idempotency-Key` scoped to the caller, fingerprints, an atomic claim, kept answers replayed with `Idempotent-Replayed` |
| `caching`, `caching/redis` | a cache with atomic `SetIfAbsent` and `Increment`, in memory or Redis (go-redis), keys shared with .NET and Node |

## Contracts supported

| Contract | Version |
|---|---|
| JSON, HTTP responses, tokens (issuing and verifying), events (Tars envelope, CloudEvents), protected data, permissions, webhooks, TOTP, passkeys, identity provider rules, SAML requests, SCIM filters and PatchOp, health, rate limits, idempotency, tenant resolution, realtime, gRPC errors and metadata | v1 |

## Tests

```sh
cd go
go test ./...
```

Tests that need a broker or a database read its URL from the same variables as Node (`REDIS_URL`, `RABBITMQ_URL`,
`POSTGRES_URL`, ...) and skip without it.

## Releases

A Go module in a subfolder is versioned by tags named after the folder: `go/v0.1.0`. See decision 2 in
[DECISIONS.md](DECISIONS.md).
