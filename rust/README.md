# Tars for Rust

The `tars-*` crates: the Rust side of the Tars ecosystem, following the same [spec](../spec/README.md) as the .NET
packages in [`dotnet/`](../dotnet/README.md) and the npm packages in [`node/`](../node/README.md), so a Rust service
reads the errors, events, tokens and headers of the others, and they read its own. Every crate's tests run the
conformance vectors of [`spec/conformance/`](../spec/conformance).

Started as roadmap stage 6. The choices behind it are in [DECISIONS.md](DECISIONS.md).

## Crates

| Crate | What it gives | Docs |
|---|---|---|
| `tars-core` | error types and their status codes, error codes (`Area.PascalCase`), Problem Details (RFC 9457), decimal strings | [core](docs/core.md) |
| `tars-context` | the request context on a tokio task-local: correlation id (`X-Correlation-ID`) and trace id (`traceparent`) | [core](docs/core.md) |
| `tars-config` | typed configuration from `TARS__SECTION__KEY` environment variables, the names .NET and Node read | [core](docs/core.md) |
| `tars-caching` | a cache contract with JSON values, atomic `set_if_absent` and `increment`, an in-memory backend | [caching](docs/caching.md) |
| `tars-caching-redis` | the Redis backend, sharing keys and values with .NET and Node | [caching](docs/caching.md) |
| `tars-http` | axum: errors as Problem Details, the request context layer, a JSON extractor with field pointers, pagination headers, the optional envelope, OpenAPI helpers | [http](docs/http.md) |
| `tars-identity` | access tokens (ES256/HS256, RFC 9068 profile): issuing, JWKS, OpenID Connect Discovery, verifying; refresh tokens, magic links, revocation | [security](docs/security.md) |
| `tars-user-context` | the current user from a verified bearer token (or cookie), an axum layer and extractor | [security](docs/security.md) |
| `tars-ai` | provider-neutral chat (tool calling) and speech clients, `AiError`, providers by name | [ai](docs/ai.md) |
| `tars-ai-gemini` | Gemini chat and speech over reqwest, with retries | [ai](docs/ai.md) |
| `tars-ai-mcp` | MCP (rmcp): tools filtered by permission, `TarsError` as tool errors | [ai](docs/ai.md) |
| `tars-authorization` | permission keys, grant patterns, roles with allow and deny, an `Authorizer` over your grant store | [security](docs/security.md) |
| `tars-data-protection` | AES-256-GCM protected data with versioned keys and a context | [security](docs/security.md) |
| `tars-totp` | TOTP codes, enrollment, no replay, recovery codes | [security](docs/security.md) |
| `tars-identity-endpoints` | the sign-in endpoints: password, API key, magic link, refresh, sign-out, tokens in headers, cookies or the body | [security](docs/security.md) |
| `tars-identity-provider` | the rules of spec/identity-provider.md (PKCE, redirect URIs, DPoP, mTLS, device codes) and RFC 9728 resource metadata | [identity provider](docs/identity-provider.md) |
| `tars-scim` | the SCIM 2.0 service provider: filters, PATCH, users and groups over your stores, the endpoints | [scim](docs/scim.md) |
| `tars-passkeys` | the passkey ceremonies and the rules of spec/passkeys.md, over an engine and your credential store | [passkeys](docs/passkeys.md) |
| `tars-passkeys-rustcrypto` | a `PasskeyEngine` on RustCrypto: ES256, EdDSA, RS256 | [passkeys](docs/passkeys.md) |
| `tars-multitenancy` | the current tenant from the token, `X-Tenant-Key` or the subdomain, refused when sources disagree | [requests](docs/requests.md) |
| `tars-rate-limit` | named fixed-window policies per caller over tars-caching, RateLimit fields, 429 with `Retry-After` | [requests](docs/requests.md) |
| `tars-idempotency` | `Idempotency-Key`: a retried POST or PATCH gets the first answer again | [requests](docs/requests.md) |
| `tars-messaging` | event names, routing keys, Tars envelope and CloudEvents, a bus with retries and dead letters | [messaging](docs/messaging.md) |
| `tars-messaging-rabbitmq` | the RabbitMQ transport (lapin), with the .NET and Node topology | [messaging](docs/messaging.md) |
| `tars-data` | the transactional outbox and inbox, database-free: the `OutboxStore` port and the relay | [data](docs/data.md) |
| `tars-data-postgres`, `-mysql`, `-sqlite` | the outbox and inbox on PostgreSQL, MySQL/MariaDB and SQLite (sqlx) | [data](docs/data.md) |
| `tars-data-mongodb` | the outbox and inbox on MongoDB | [data](docs/data.md) |
| `tars-webhooks` | Standard Webhooks v1/v2a signing and verification, content digests, delivery rules | [webhooks](docs/webhooks.md) |
| `tars-observability` | a span per request with `tars.correlation_id`, JSON logs | [observability](docs/observability.md) |
| `tars-feature-flags` | declared global switches with parents and stored overrides, a guard answering 404 `Tars.FeatureDisabled` | [feature flags](docs/feature-flags.md) |
| `tars-feature-flags-openfeature` | the OpenFeature provider over the Tars flags, and the OpenFeature client as the guards' client | [feature flags](docs/feature-flags.md) |
| `tars-email` | the e-mail message, the `EmailSender` trait and a logging sender | [communication](docs/communication.md) |
| `tars-email-smtp` | the SMTP sender (lettre) | [communication](docs/communication.md) |
| `tars-telegram` | a Bot API client behind a trait: messages, keyboards, voice, polling, webhooks, files; text helpers | [communication](docs/communication.md) |
| `tars-realtime` | messages over Server-Sent Events and WebSocket (axum): targets, replay on reconnect, client requests, backplane and replay ports | [realtime](docs/realtime.md) |
| `tars-realtime-redis` | the Redis pub/sub backplane | [realtime](docs/realtime.md) |
| `tars-grpc` | gRPC status codes and `grpc-status-details-bin` for Tars errors, both ways, framework-free | [grpc](docs/grpc.md) |
| `tars-grpc-tonic` | tonic: `Status` conversions, a server layer for context, user and tenant, a client interceptor | [grpc](docs/grpc.md) |
| `tars-health` | `/health/live` and `/health/ready` in health+json, checks in parallel with a timeout | [health](docs/health.md) |

`tars-conformance` is test support only: it reads the vector files.

## Spec contracts

| Contract | Version | Status in Rust |
|---|---|---|
| JSON | v1 | decimal strings (vectors pass) |
| HTTP responses | v1 | error types, codes, Problem Details, pagination (vectors pass) |
| Health checks | v1 | vectors pass |
| Tokens | v1 | vectors pass |
| Permissions | v1 | vectors pass |
| Protected data | v1 | vectors pass |
| TOTP | v1 | vectors pass |
| Events | v1 | event names, routing keys and envelope vectors pass |
| SQL tables | v1 | the outbox and inbox DDL of PostgreSQL, MySQL and SQLite is what the tests run |
| Webhooks | v1 | Standard Webhooks, content digest and delivery vectors pass; RFC 9421 deferred |
| Realtime | v1 | sse, targets, replay, client messages and backplane vectors pass |
| gRPC | v1 | toStatus and fromStatus vectors pass; Node interop test |
| Headers | v1 | correlation, tenant, idempotency and rate limit vectors pass |
| Passkeys | v1 | vectors pass |
| Identity provider | v1 | vectors pass; the authorization server is not ported ([DECISIONS 30](DECISIONS.md)) |
| SCIM | v1 | vectors pass |
| SAML | v1 | not ported yet ([DECISIONS 23](DECISIONS.md)) |

## Building

```sh
cd rust
cargo fmt --all --check
cargo clippy --workspace --all-targets
cargo test --workspace
```

Tests that need a server (Redis, RabbitMQ, PostgreSQL, MySQL, MongoDB, Mailpit) skip without its URL: `REDIS_URL`,
`RABBITMQ_URL`, `POSTGRES_URL`, `MYSQL_URL`, `MONGODB_URL` (a replica set), `MAILPIT_URL` (with `SMTP_HOST` / `SMTP_PORT`), as in `.github/workflows/ci-rust.yml`.

## Examples

| Example | What it shows |
|---|---|
| [`examples/grpc`](examples/grpc) | the Orders service of the .NET and Node gRPC examples on tonic; `node/examples/grpc/test/interop-rust.test.ts` has Node and Rust call each other (`TARS_RUST_GRPC_EXAMPLE`) |
| [`examples/webhooks`](examples/webhooks) | sends and receives Standard Webhooks with the API of the .NET and Node examples; `node/examples/webhooks/test/interop-rust.test.ts` has Node and Rust send to each other (`TARS_RUST_WEBHOOKS_EXAMPLE`) |

## Composition

There is no container (decision 6): each crate gives constructors and traits, the application builds what it needs
once at startup and hands it to axum as `State`. Each crate's doc has a **Composition** section saying what to build
and what it needs.
