# Tars spec

What every Tars implementation (`dotnet/`, `node/`, any later one) must agree on, because it crosses a process boundary: an HTTP response another service or a frontend reads, an event another service consumes, a token another service verifies.

Everything else (DI, mediator, repositories, options) is **not** spec: each implementation does it the idiomatic way for its language and only shares the ideas.

## Principles

1. **Market standards by default.** Where an RFC or an established standard exists (Problem Details, OIDC, W3C Trace Context), the default is that standard, not something of our own. The one exception is the event wire format: the Tars envelope is the default, because it mirrors the outbox and Tars can extend it; CloudEvents ships alongside it (D3).
2. **Everything customizable.** The defaults are the standard; an application can still override any of them when it needs to (another envelope, another error mapping, another header name, another algorithm). The spec says what the default is; each implementation must expose the knob to change it. A changed default is the application's choice and leaves the spec for that application only.
3. **Crypto agility.** Every signed or encrypted artifact says which algorithm and which key produced it (`alg` and `kid` in a JWT, the key version prefix of protected data). Verifiers accept a configured list of algorithms, and several keys live side by side during a rotation. Moving to another algorithm, post-quantum ones included, is configuration, not a rewrite.
4. **Only the wire.** If two implementations can differ without anyone outside noticing, it doesn't belong here.

## Contracts

| Contract | What it fixes |
|---|---|
| [JSON](json.md) | field names, dates, decimals, ids, enums |
| [HTTP responses and errors](http-responses.md) | success bodies, Problem Details errors, error codes, status mapping, pagination |
| [Events](events.md) | event names, versions, routing keys, wire formats, deduplication |
| [Tokens](tokens.md) | access token claims, signing, discovery |
| [Permissions](permissions.md) | permission keys, grant patterns, how grants combine |
| [Headers](headers.md) | correlation, tracing, tenant, credentials, idempotency, rate limits |
| [Protected data](protected-data.md) | secrets encrypted at rest: format, context, keys |
| [Passkeys](passkeys.md) | WebAuthn ceremonies: the JSON exchange, the options Tars asks for, the checks, the errors |
| [Health checks](health.md) | liveness and readiness endpoints, the health+json body, status codes |
| [TOTP](totp.md) | authenticator-app codes: the secret, the enrollment URI, verification without replay, recovery codes |
| [Webhooks](webhooks.md) | the request, Standard Webhooks and RFC 9421 signatures, verification, delivery and retries |
| [Realtime](realtime.md) | Server-Sent Events and WebSocket: the message, targets, reconnecting, the `tars.v1` subprotocol, the backplane |
| [gRPC](grpc.md) | metadata, Tars errors as gRPC status codes and `google.rpc.Status` details, authorization |
| [Identity provider](identity-provider.md) | Tars as an OAuth 2.1 / OpenID Connect provider: flows, parameters, clients, tokens, DPoP, mutual TLS, interactions, resource metadata |
| [SCIM](scim.md) | provisioning users and groups from a directory: resources, filters, PATCH, errors |
| [SAML](saml.md) | Tars as a SAML 2.0 identity provider: requests, responses, signatures |

Every contract is `v1, draft` until both implementations pass its conformance vectors. Final: JSON and HTTP responses (`dotnet-v0.11.0`, `node-v0.3.0`); permissions and protected data (`dotnet-v0.12.0`, `node-v0.7.0`); events (`dotnet-v0.11.0`, `node-v0.5.0`); passkeys (`dotnet-v0.14.0`, `node-v0.12.0`); headers (`dotnet-v0.16.0`, `node-v0.14.0`); health checks (`dotnet-v0.17.0`, `node-v0.15.0`); TOTP (`dotnet-v0.18.0`, `node-v0.16.0`); webhooks, realtime and gRPC (`dotnet-v0.19.0`, `node-v0.17.0`); tokens (its vectors came after `dotnet-v0.17.0` and `node-v0.15.0`, which already pass them).

## Decisions

| | Decision | Chosen |
|---|---|---|
| D1 | Error code format | `Area.PascalCase`; framework codes in the `Tars.` area |
| D2 | 401/403 bodies | always a Problem Details body |
| D3 | Event wire format | configurable: Tars envelope (default), CloudEvents, MassTransit envelope |
| D4 | Token signing | asymmetric (ES256) with JWKS, OIDC Discovery and the RFC 9068 profile; ML-DSA when JOSE standardizes it |
| D5 | Correlation id | `X-Correlation-ID` next to `traceparent` |
| D6 | HTTP bodies | errors as RFC 9457 Problem Details; success bodies without an envelope |
| D7 | JSON conventions | RFC 3339 dates, decimals as strings, ids as strings, kebab-case enums |
| D8 | Webhook signatures | Standard Webhooks (default, `v1` HMAC and `v2a` Ed25519); RFC 9421 HTTP Message Signatures per endpoint |
| D9 | Server push | one message for SSE and WebSocket (the webhook body plus `id`), a `tars.v1` subprotocol of our own instead of SignalR or Socket.IO, so both implementations serve the same clients; Redis pub/sub backplane |
| D10 | gRPC errors | the HTTP status of the Tars error decides the gRPC code; the Tars code in a `google.rpc.ErrorInfo` (domain `tars`), validation errors in a `google.rpc.BadRequest` |
| D11 | Errors of standard protocols | the protocol's own error format where a standard fixes one (OAuth `error` JSON, the SCIM error, SAML status codes), so stock clients understand them; Problem Details everywhere else |

## Shared tables

[`sql/`](sql/) holds the DDL of the tables both implementations read and write (outbox, inbox, webhooks, identity provider), once per database dialect. It is the only copy: the .NET packages and the npm packages ship these files under `sql/`, and their tests create their tables from them. A column change goes here first.

## Conformance vectors

[`conformance/`](conformance/) holds JSON files with inputs and the exact expected outputs. Every implementation runs its own tests against **these same files**; a change that breaks the contract turns that implementation's CI red. A vector file is the source of truth over the prose when they disagree.

Each file has a `description`, which explains the shape of its cases, and one or more arrays of cases. Vectors test the defaults; a customized application is outside them.

## Versioning

- The spec has its own version per contract (`events v1`, `http-responses v1`). A breaking change to the wire bumps that contract's version.
- Each implementation states which contract versions it supports in its own README.
- Changing a contract is one pull request that updates the prose, the vectors and every implementation together.

## Rules for writing the spec

- Describe the wire, not an API: JSON fields, header names, claim names, string formats.
- Name the standard a rule comes from, and say where we deviate from it and why.
- Every rule that can be checked by a program gets a vector.
