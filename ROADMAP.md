# Roadmap

Where the Tars ecosystem is going, in order. The [spec](spec/README.md) fixes what crosses process boundaries; this page tracks the work and the market standards to adopt.

## Stages

| # | Stage | Status |
|---|---|---|
| 1 | Repository reorganized: .NET in `dotnet/`, releases per language (`dotnet-v*`), breaking changes release a minor while in `0.x` | done |
| 2 | Spec v1: JSON, HTTP responses, events, tokens, permissions, headers, with conformance vectors | written; each contract stays `draft` until .NET and Node both pass its conformance vectors; final so far: JSON, HTTP responses, events, tokens, permissions, protected data, headers, passkeys, health checks, TOTP, webhooks, realtime and gRPC (see [spec/README.md](spec/README.md)) |
| 3 | .NET adopts the spec (see below) | done (`dotnet-v0.11.0`, adopted by pandora 1.17.0) |
| 4 | Node phase 0: monorepo, core, context (AsyncLocalStorage), config, DI descriptors, and the first family (caching), each piece working in Express, Fastify, NestJS and Next.js, with and without a container (Awilix) | done (`node-v0.1.0`) |
| 5 | Node families, in order: observability, HTTP, user context, messaging, data, security, multitenancy, feature flags, communication, AI | done (`node-v0.11.0`) |
| 6 | Rust (`rust/`), as a learning project: a thin slice first (HTTP responses and Problem Details, then tokens, then an `axum` service in the interop tests), written by hand and checked against the same conformance vectors; parity with .NET and Node only if the slice proves worth it | idea, not started |

### Stage 3: .NET adopting the spec

Released as minor versions while in `0.x`; pandora is updated alongside.

- Errors as RFC 9457 Problem Details; success bodies without an envelope by default (the envelope stays as an option); 401/403 always with a body.
- Framework error codes in the `Tars.` area.
- JSON conventions: decimals as strings, large integers as strings, kebab-case enums.
- Event names validated at startup; configurable wire formats (Tars envelope default, CloudEvents, MassTransit envelope); reader chosen by `content-type`.
- Inbox for consumers.
- Tokens: ES256 + JWKS, `typ: at+jwt`, `client_id`, OIDC Discovery; HS256 kept for single-service applications.
- Conformance tests reading `spec/conformance/`.

## Standards to adopt

Status: **in** (Tars has it), **spec** (fixed in the spec, to implement), **planned**.

Each standard, once it is in Tars, becomes a rule in the [devkit](https://github.com/leonardopottmayer/devkit) handbook, mandatory for every project where it says so (supply chain first).

### Identity and authentication

Tars is an OAuth **client** today (sign-in with Google and Microsoft) and issues its own tokens. Becoming an OAuth/OIDC **provider** (other applications signing in through it) follows the same shape as every other family: a provider-neutral contract, and one adapter package per library behind it, like `Caching.Redis` and `Caching.Memory`. The first adapters wrap the certified market libraries instead of implementing the protocol from scratch; the contract leaves room for others, our own included.

| Package (.NET) | Package (Node) | Role |
|---|---|---|
| `Security.Identity.Provider.Abstractions` | `identity-provider` (contracts) | what the application implements and calls: user lookup, consent, clients, scopes, signing keys; nothing library-specific |
| `Security.Identity.Provider` | `identity-provider` (runtime) | discovery, JWKS, the token profile, wiring to the existing identity (users, sessions, MFA, passkeys) |
| `Security.Identity.Provider.OpenIddict` | `identity-provider-oidc` (over `oidc-provider`) | the protocol engine: authorization, token, introspection, revocation, userinfo endpoints |

| Standard | What it gives | Status |
|---|---|---|
| JWT (RFC 7519), JWS, JWK/JWKS (RFC 7517) | tokens and published keys | in |
| JWT access token profile (RFC 9068) | interoperable access tokens | in |
| OpenID Connect Discovery | verifiers configured from the issuer URL | in |
| OAuth 2.1 (consolidates RFC 6749 with PKCE, RFC 7636) | authorization code flow for SPAs and mobile apps | planned |
| OpenID Connect Core | ID tokens, userinfo: Tars as an identity provider | planned (adapters above) |
| Client credentials | machine-to-machine tokens, beside API keys | planned |
| Authorization server metadata (RFC 8414) | clients configured from the issuer URL, OAuth side | planned |
| Protected resource metadata (RFC 9728) | a client that knows only an API's URL finds its authorization server (MCP) | planned |
| Resource indicators (RFC 8707) | the token's audience is the API the client asked for (MCP) | planned |
| Authorization server issuer identification (RFC 9207) | `iss` in the authorization response, against mix-up attacks | planned |
| Dynamic client registration (RFC 7591) | clients registering themselves | planned |
| OAuth Client ID Metadata Documents (IETF draft) | a client identified by the URL of its metadata, no registration (MCP) | planned |
| Token introspection (RFC 7662) and revocation (RFC 7009) | checking and revoking tokens over HTTP | planned |
| Passkeys (WebAuthn Level 3, FIDO2) | passwordless sign-in with device keys | in |
| TOTP (RFC 6238) | authenticator-app second factor | in |
| Device authorization (RFC 8628) | sign-in on TVs, CLIs and devices without a browser | planned |
| Token exchange (RFC 8693) | a service calling another on behalf of the user | planned |
| DPoP (RFC 9449) | tokens bound to the client's key, useless if stolen | planned |
| Pushed authorization requests (RFC 9126) | authorization parameters sent server-to-server | planned |
| Mutual TLS for OAuth (RFC 8705) | certificate-bound tokens between services | planned |
| SCIM 2.0 (RFC 7643, 7644) | provisioning users from a company directory | planned |
| SAML 2.0 | enterprise single sign-on with older identity providers | planned |

### Communication

| Standard | What it gives | Status |
|---|---|---|
| OpenAPI 3.1 | HTTP contract, generated clients | in |
| Problem Details (RFC 9457) | one error format | in |
| CloudEvents 1.0 | one event format across languages and tools | in |
| AsyncAPI 3.0 | the event contract, documented and generated like OpenAPI | in |
| Standard Webhooks, HTTP Message Signatures (RFC 9421) | signed, verifiable webhooks in and out | in |
| Server-Sent Events, WebSocket | server push to browsers | in |
| gRPC | typed service-to-service calls | in |
| MCP | tools for AI agents | in |

### Reliability

| Standard | What it gives | Status |
|---|---|---|
| Transactional outbox | no lost events | in |
| Inbox | no duplicate processing | in |
| Idempotency-Key (IETF draft) | safe retries of POST/PATCH | in |
| RateLimit fields (IETF draft) + `429`/`Retry-After` | clients slow down before being refused | in |
| Health checks (`/health/live`, `/health/ready`) | orchestrators and Docker know when to restart or route | in |

### Feature flags and observability

| Standard | What it gives | Status |
|---|---|---|
| W3C Trace Context, OpenTelemetry | traces, metrics and logs across services | in |
| OpenTelemetry semantic conventions | standard attribute names, so dashboards work unchanged | in: HTTP, client and runtime telemetry come from the official instrumentations; Tars adds only `url.full` (masked) and `tars.correlation_id` |
| OpenFeature | a standard flag API with SDKs per language; Tars flags become a provider | in |

### Cryptography

| Area | Plan |
|---|---|
| TLS | hybrid post-quantum key exchange (`X25519MLKEM768`) at the reverse proxy and runtime; infrastructure, not framework code |
| Data at rest | AES-256-GCM (Tars DataProtection) is already quantum-resistant; nothing to do |
| Signatures | ES256 now with crypto agility; ML-DSA (FIPS 204) when JOSE standardizes it |
| Key encapsulation | ML-KEM (FIPS 203), hybrid, if Tars ever encrypts for another party |

### Supply chain

| Standard | What it gives | Status |
|---|---|---|
| Dependabot, pinned actions | known-vulnerable and moving dependencies caught | in |
| Build provenance (SLSA, GitHub artifact attestations) | proof that a package was built by this repository's CI from a given commit | in |
| SBOM (CycloneDX) | the list of everything inside each release, for vulnerability scanning | in |
