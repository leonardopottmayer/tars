# Tars for Rust: decision log

Every real choice made while building `rust/`, for review. Each entry: the problem, the options with their
trade-off, the one chosen (⭐) and why. Newest at the bottom; an entry that a later one replaces says so.

## 1. Where the code is built and tested locally

- **Date**: 2026-12-19
- **Problem**: the development machine has no Rust toolchain (no `rustup`, `cargo`, MSVC Build Tools), and installing
  `rustup` from the session was blocked by the permission system. Code that is never compiled is worse than no code.
- **Options**:
  - A. Install `rustup` on the host (GNU or MSVC host). Fastest builds; needs the user's approval and, for MSVC, a
    multi-GB Build Tools install.
  - B. Build and test inside a throwaway `rust:1` Docker container that mounts the worktree, with the target folder and
    registry in named volumes. Nothing installed on the host; Linux, like CI; a little slower.
  - C. Write without compiling and let GitHub Actions find the errors. No local feedback loop.
- **Chosen**: ⭐ **B**. Same OS as CI, nothing on the host, and every crate with a C dependency builds. Nothing in the
  repository depends on it: CI and any developer with `rustup` run plain `cargo`.

## 2. Workspace layout and crate granularity

- **Date**: 2026-12-19
- **Problem**: .NET ships one NuGet package per family and adapter, Node one npm package each. Rust can split the same
  way or put adapters behind Cargo features.
- **Options**:
  - A. One crate per package, like .NET and Node: `tars-caching`, `tars-caching-redis`... Names line up across
    languages; each adapter's heavy client (redis, lapin, sqlx) is a separate dependency.
  - B. One crate per family, adapters as Cargo features (`tars-caching = { features = ["redis"] }`). Fewer crates; a
    feature matrix to test.
  - C. One `tars` crate with features for everything. Simplest to depend on; slow builds, everything versioned as one.
- **Chosen**: ⭐ **A**, with one relaxation: a framework adapter that is a few lines (an axum layer) lives in the
  family's crate behind no feature, since axum is the only web framework (see 4). Crates live in `rust/crates/`, examples
  in `rust/examples/`, one Cargo workspace in `rust/Cargo.toml`.

## 3. Async runtime

- **Date**: 2026-12-19
- **Problem**: async code has to run on some executor, and the request context (see 7) is tied to it.
- **Options**:
  - A. tokio. The de-facto runtime: axum, tonic, sqlx, redis, lapin all run on it.
  - B. smol / async-std. Smaller; async-std is discontinued and most clients need tokio anyway.
  - C. Runtime-agnostic crates. Most flexible; every clock, spawn and task-local needs an abstraction.
- **Chosen**: ⭐ **A**. Every client library the families need is tokio-first.

## 4. Web framework

- **Date**: 2026-12-19
- **Problem**: the HTTP families (Problem Details, context, user context, health, rate limit, idempotency, webhooks)
  need a server integration. Node supports four frameworks; .NET has one.
- **Options**:
  - A. axum, with the cross-cutting pieces as tower layers. The roadmap's choice; tower layers also work in tonic and
    any hyper/tower server.
  - B. actix-web. Mature and fast; its own actor runtime and middleware model, not tower.
  - C. Framework-neutral functions plus adapters for both. Like Node; twice the adapter code for a learning project.
- **Chosen**: ⭐ **A**. Framework-neutral logic (the spec rules) stays in plain functions, so another adapter can be
  added later without touching them.

## 5. Error model

- **Date**: 2026-12-19
- **Problem**: .NET throws `TarsException`s and Node throws `TarsError`; Rust has no exceptions.
- **Options**:
  - A. One `TarsError` struct (type, code, detail, field errors) returned in `Result`, converted to Problem Details by
    the HTTP crate (`IntoResponse`) and to `google.rpc.Status` by the gRPC crate. Crates with their own failure modes
    (protocol parsing, I/O) use a `thiserror` enum that converts into `TarsError` where it reaches a client.
  - B. `anyhow::Error` everywhere, downcasting at the edge. Less typing; the type of a failure is lost in signatures.
  - C. One big enum of every error of every family. Exhaustive matching; every family edits one shared type.
- **Chosen**: ⭐ **A**. It is the spec's model (the type decides the status) in Rust's idiom.

## 6. Composition (the DI question)

- **Date**: 2026-12-19
- **Problem**: .NET has one `AddTars*` method per registered item on `IServiceCollection`; Node has descriptors that work
  with or without Awilix. Rust has no standard container.
- **Options**:
  - A. No container: each family exposes plain constructors and traits; the application wires them with `Arc<dyn Trait>`
    and puts what handlers need in axum's `State`. What .NET registers, Rust passes.
  - B. A DI crate (`shaku`, `inject`). Closer to .NET; uncommon in Rust, more macros, little gain.
  - C. A `tars-di` crate of our own with a type map. Mirrors Node's descriptors; nobody in Rust would expect it.
- **Chosen**: ⭐ **A**. There is no `tars-di` crate. Each crate's docs have a **Composition** section in place of .NET's
  **Registration** section: what to construct and what it needs.

## 7. Request context propagation

- **Date**: 2026-12-19
- **Problem**: correlation id, user, tenant and the unit of work travel with a request through every `.await`
  (AsyncLocalStorage in Node, `AsyncLocal` in .NET).
- **Options**:
  - A. `tokio::task_local!`, one per crate (context, user, tenant, unit of work), set by a tower layer.
    Matches the other languages; a spawned task does not inherit it (it must be passed or re-scoped).
  - B. Pass a context argument everywhere. Explicit; every signature grows.
  - C. Store it on `tracing` spans. Already propagated for logs; reading values back from spans is awkward and slow.
- **Chosen**: ⭐ **A**.

## 8. Configuration

- **Date**: 2026-12-19
- **Problem**: the other implementations read `TARS__SECTION__KEY` environment variables into typed settings and fail at
  startup when one is wrong.
- **Options**:
  - A. A small `tars-config` crate: environment variables into a JSON tree with the Node naming rules, then serde into
    the application's type, strings parsed as numbers and booleans when the type asks.
  - B. The `config` crate. Files, layering, many sources; its env naming differs from .NET/Node and needs setup.
  - C. `figment`. Similar to B; same naming mismatch.
- **Chosen**: ⭐ **A**. About 150 lines and the same names the .NET and Node services read, so one `.env` configures
  all three.

## 9. Releases and packaging

- **Date**: 2026-12-19
- **Problem**: .NET and Node release with semantic-release per language (`dotnet-v*`, `node-v*` tags) and publish to
  GitHub Packages. GitHub Packages has no Cargo registry.
- **Options**:
  - A. Release to crates.io with `rust-v*` tags now. Public, versioned; needs a crates.io token and the `tars-*` names,
    several of which are taken by unrelated crates, so a rename (`pottmayer-tars-*`) first.
  - B. No registry: consumers use git dependencies pinned to a `rust-v*` tag. No token; Cargo resolves a whole
    workspace from git fine.
  - C. Defer releases: CI only, every crate `publish = false`, version `0.1.0`, until the slice proves worth it
    (roadmap stage 6).
- **Chosen**: ⭐ **C**. The roadmap calls Rust a learning project with parity "only if the slice proves worth it";
  choosing a registry and crate names is the user's call. When it is made, B needs only a tag step in a
  `release-rust.yml` like the Node one, and A additionally the rename.

## 10. Lockfile, edition and minimum Rust version

- **Date**: 2026-12-19
- **Problem**: whether to commit `Cargo.lock`, and which edition and MSRV to target.
- **Options**:
  - A. Commit `Cargo.lock`, edition 2024, `rust-version = 1.85` (the first with edition 2024). Reproducible CI
    (`--locked`), Dependabot updates it like `pnpm-lock.yaml`.
  - B. No lockfile (the old advice for libraries). Catches breakage from new dependency versions; CI not reproducible.
  - C. Edition 2021 for a lower MSRV. Wider reach; nobody consumes these crates yet.
- **Chosen**: ⭐ **A**.

## 11. Cryptography library

- **Date**: 2026-12-19
- **Problem**: tokens (ES256, HS256), protected data (AES-256-GCM), webhooks (HMAC, Ed25519, ECDSA P-256, RSA-PSS),
  TOTP (HMAC-SHA1) and passkeys need primitives.
- **Options**:
  - A. RustCrypto (`p256`, `ed25519-dalek`, `rsa`, `hmac`, `sha1`, `sha2`, `aes-gcm`). Pure Rust, every algorithm of
    the spec, builds anywhere; `rsa` had a timing advisory (RUSTSEC-2023-0071) that matters only for private-key
    operations on attacker-timed paths.
  - B. `ring` / `aws-lc-rs`. Fast, audited; no RSA-PSS signing with SHA-512 and arbitrary keys in ring's API, C/asm
    build.
  - C. OpenSSL bindings. Everything; a system dependency and its versions.
- **Chosen**: ⭐ **A**. One family of crates for every algorithm the spec names. JWS (compact serialization) is a few
  lines over it, so tokens don't need a JWT crate (see the tokens decision).

## 12. Async methods on trait objects

- **Date**: 2026-12-19
- **Problem**: ports such as `CacheBackend`, `MessageTransport` or `OutboxStore` are used as `Arc<dyn Trait>` (decision 6),
  and native `async fn` in traits (Rust 1.75) is not object-safe.
- **Options**:
  - A. The `async-trait` crate: boxes each future; one attribute per trait and impl. Universal, a heap allocation per
    call (negligible next to I/O).
  - B. Native `async fn` in traits with generics instead of `dyn`. No allocation; every consumer becomes generic over
    the backend, which spreads type parameters through applications.
  - C. Hand-written `Pin<Box<dyn Future>>` return types. Same cost as A without the macro, much noisier.
- **Chosen**: ⭐ **A**. Simple signatures for applications; revisit when `dyn` async traits are stable in Rust.

## 13. OpenAPI helpers

- **Date**: 2026-12-19
- **Problem**: .NET and Node add the `HttpProblem` schema and the error responses to the OpenAPI document of any
  generator. Rust's generators (`utoipa`, `aide`) each have their own document model.
- **Options**:
  - A. Defer: no OpenAPI helper until a Rust service publishes a document. Nothing to maintain now.
  - B. A `utoipa` integration (`ProblemDetails: ToSchema`, a modifier that adds the responses). The most used
    generator; ties the crate to it.
  - C. A post-processor over the document as `serde_json::Value`, generator-neutral like Node's `withTarsErrors`.
- **Chosen**: ⭐ **A**, with **C** as the plan when a service needs it: it is the Node design and works with any generator.
  C is now done (decision 32).

## 14. How framework errors become Problem Details in axum

- **Date**: 2026-12-19
- **Problem**: axum answers a missing route, a wrong method and extractor rejections itself, with empty or plain-text
  bodies, and a panic drops the connection. Every error must be Problem Details (spec/http-responses.md).
- **Options**:
  - A. One outermost tower layer that rewrites error responses with no body or a `text/plain` body, catches panics, and
    fills `instance`/`traceId` of the Problem Details the handlers return. A handler's own JSON error body stays.
  - B. A `fallback` handler for 404 plus a custom rejection for every extractor. Precise; 405 and third-party
    extractors still slip through.
  - C. `tower-http`'s `CatchPanicLayer` plus B. More dependencies for the same result.
- **Chosen**: ⭐ **A**, plus a Tars `Json` extractor so body errors carry field pointers instead of a generic 400.

## 15. JWT implementation

- **Date**: 2026-12-19
- **Problem**: tokens need ES256 and HS256 JWS, JWK parsing and the exact checks of spec/tokens.md (`typ: at+jwt`,
  algorithm allow-list, skew, required claims).
- **Options**:
  - A. `jsonwebtoken`. The most used crate; its crypto backend is `ring` or `aws-lc-rs`, `typ` checking is manual, JWK
    support partial.
  - B. `josekit`. Complete JOSE; OpenSSL underneath.
  - C. JWS compact over RustCrypto (`p256`, `hmac`) in tars-identity: about 150 lines, every check visible, the same
    crypto as the rest (decision 11).
- **Chosen**: ⭐ **C**. The token vectors pass, including `alg: none`, HS256 against an ES256 verifier and unknown `kid`.

## 16. Scope of tars-identity in Rust

- **Date**: 2026-12-19
- **Problem**: .NET's and Node's identity packages also hold refresh tokens with rotation and reuse detection,
  revocation, magic links and the sign-in endpoints, all over the application's user store.
- **Options**:
  - A. The token contract only: issuing, JWKS, discovery and verification. What crosses process boundaries; a Rust
    service can verify tokens from the .NET or Node issuer and issue its own.
  - B. Port the whole sign-in flow. Parity; a lot of endpoint code a learning slice doesn't need.
  - C. Verification only. The smallest; a Rust service could never issue.
- **Chosen**: ⭐ **A**. The sign-in flow is deferred until a Rust service owns sign-in. Ported since (decision 32).

## 17. TOTP engine

- **Date**: 2026-12-19
- **Problem**: .NET and Node put TOTP behind a swappable engine (Otp.NET, otpauth) with an adapter package.
- **Options**:
  - A. A `totp-rs` adapter crate, like the other languages. Mirrors the layout; another dependency for ~30 lines.
  - B. RFC 6238 in tars-totp itself (HMAC-SHA1, dynamic truncation), the service over a `TotpStore` trait. One crate,
    the vectors check it.
  - C. Both: own code plus an optional engine seam. Flexibility nobody asked for.
- **Chosen**: ⭐ **B**.

## 18. Messaging handlers and payloads

- **Date**: 2026-12-19
- **Problem**: .NET binds an event to a CLR type and Node to a Standard Schema; Rust needs a typed handler over one
  dyn-safe bus.
- **Options**:
  - A. Events as `EventDefinition` values (name, version, keyed, format); handlers are closures over any
    `DeserializeOwned` payload, the envelope keeps `serde_json::Value`. One bus type, typed handlers, validation is
    serde's.
  - B. A trait per event type (`impl Event for OrderPlaced { const NAME }`). Compile-time names; every publish and
    subscribe generic, and renaming the type is tempting to move the name.
  - C. Untyped `Value` handlers only. The least code; every handler parses by hand.
- **Chosen**: ⭐ **A**. A payload that doesn't deserialize fails the delivery, so it is retried and dead-lettered like
  a throwing handler.

## 19. RabbitMQ client and Kafka

- **Date**: 2026-12-19
- **Problem**: the RabbitMQ transport needs an AMQP 0-9-1 client; .NET and Node also ship Kafka.
- **Options**:
  - A. `lapin` for RabbitMQ (the mature async client, publisher confirms), Kafka deferred.
  - B. `amqprs`. Smaller, younger, fewer users.
  - C. `lapin` plus `rdkafka` for Kafka. Parity; rdkafka links librdkafka (C, cmake), which complicates the build and
    CI for a transport no Rust service needs yet.
- **Chosen**: ⭐ **A**. The `Transport` trait's `keyed_routing() == false` path is already there for a Kafka transport.
  Reconnecting is left to the process (lapin doesn't reconnect); the readiness check reports a dropped connection.

## 20. Unit of work and databases

- **Date**: 2026-12-19
- **Problem**: .NET and Node hide the transaction behind an ambient unit of work and support many databases and ORMs
  (EF Core; pg, mysql, sqlite, mssql, oracle, Prisma, Drizzle...) plus MongoDB.
- **Options**:
  - A. sqlx on PostgreSQL, the transaction passed explicitly (`&mut PgConnection`), no unit-of-work type. Idiomatic
    Rust (the borrow checker already guarantees one transaction per call); one database, the one the services use.
  - B. A task-local unit of work like Node's. Mirrors the API; hides which connection a query runs on, and sqlx
    transactions can't be shared across a task-local without a mutex.
  - C. Every sqlx backend (Postgres, MySQL, SQLite) behind a dialect layer. Parity; three times the SQL and tests for
    databases no Rust service uses.
- **Chosen**: ⭐ **A**. SQLite, MySQL and MongoDB are deferred; the tables are spec/sql's, so a relay in any language can
  drain an outbox another wrote. The inbox claims with `ON CONFLICT DO NOTHING`, so concurrent deliveries need no retry.
  SQLite, MySQL and MongoDB are ported since (decision 28).

## 21. Webhooks scope

- **Date**: 2026-12-19
- **Problem**: spec/webhooks.md has two signing schemes (Standard Webhooks, the default; RFC 9421 HTTP Message
  Signatures with four algorithms, derived components and a webhook profile) plus delivery through the outbox, endpoint
  stores and disabling.
- **Options**:
  - A. Standard Webhooks v1 and v2a (sign, verify with rotation and tolerance), content digests, the delivery outcome
    and schedule rules, and one signed attempt over reqwest; RFC 9421 deferred. Every default path interoperates.
  - B. A plus RFC 9421. Parity; the component parser, structured fields and RSA-PSS (the `rsa` crate) are a large,
    security-sensitive surface for the non-default scheme.
  - C. Verification only. A Rust service could receive but never send.
- **Chosen**: ⭐ **A**. RFC 9421 waits for a receiver that asks for it. The endpoint store and the attempt loop over
  the outbox are left to the application: `deliver` returns the outcome and the delay before the next attempt.

## 22. Observability over tracing

- **Date**: 2026-12-19
- **Problem**: .NET and Node start OpenTelemetry (traces, metrics, logs, OTLP) and put `tars.correlation_id` on the
  request span and log lines. Rust's OpenTelemetry crates (`opentelemetry`, `-otlp`, `-sdk`, `tracing-opentelemetry`)
  release in lockstep and break often between minor versions.
- **Options**:
  - A. `tracing` only: a span per request with the method, path, status and `tars.correlation_id`, and JSON logs that
    carry the span's fields. Export is the app's: adding `tracing-opentelemetry` to its subscriber exports the same
    spans. No pinned OTel versions in Tars.
  - B. A or plus an `init` that wires OTLP from the `OTEL_*` variables. Parity with Node's `startObservability`; Tars
    pins four fast-moving crates and every app inherits their versions.
  - C. Nothing: apps use `tower-http`'s `TraceLayer`. No correlation id on spans.
- **Chosen**: ⭐ **A**. The trace id still reaches Problem Details through `tars_context::set_trace_id_source` once an
  app installs OpenTelemetry.

## 23. Families not ported in this pass

- **Date**: 2026-12-19
- **Problem**: the Node stage also covers gRPC, realtime, passkeys, the identity provider (OAuth/OIDC server, SCIM,
  SAML), feature flags, communication (email, Telegram) and AI (Gemini, MCP). Each is a large surface; porting them
  all at once would leave each one shallow.
- **Options**:
  - A. Port the contracts every service touches (errors, context, config, cache, HTTP, health, tokens, user context,
    permissions, protected data, TOTP, tenants, rate limits, idempotency, events and RabbitMQ, outbox/inbox, webhooks,
    observability) and defer the rest, each with what it needs.
  - B. Thin crates for everything: the pure rules each spec's vectors check, without servers or adapters. Every
    vector file green; much of it unusable without the server half.
  - C. Stop and ask which families matter. Blocks the work.
- **Chosen**: ⭐ **A**. Deferred, and what each needs:
  - **gRPC** (spec/grpc.md, grpc.json): tonic, the status mapping and `grpc-status-details-bin` (`google.rpc.Status`
    with `ErrorInfo`/`BadRequest`, via `prost`/`tonic-types`), interceptors for context, tenant and token, and the
    Node interop test (`TARS_DOTNET_GRPC_EXAMPLE` has a Rust twin to add).
  - **Realtime** (realtime.json): SSE with replay over axum, the Redis backplane.
  - **Passkeys** (passkeys.json): WebAuthn ceremonies; `webauthn-rs` behind the Tars store and options, checked
    against the vectors.
  - **Identity provider, SCIM, SAML**: the OAuth/OIDC server (PKCE, DPoP, device flow, client ID metadata), SCIM
    filters and patches, SAML requests and signatures (XML-DSig); together the largest family.
  - **Feature flags**: an OpenFeature provider (`open-feature` crate) answering `Tars.FeatureDisabled`.
  - **Communication**: email over SMTP (`lettre`), Telegram over reqwest.
  - **AI**: Gemini over reqwest, MCP over `rmcp`.
  - Also deferred within ported families: Kafka (19), SQLite/MySQL/MongoDB (20), RFC 9421 (21), OTLP setup (22), the
    identity sign-in flow (16), OpenAPI helpers (13), releases (9).
  - **Since then** (2026-12-20): feature flags (24), communication (25), realtime (26), gRPC (27), SQLite, MySQL and
    MongoDB (28), passkeys (29), the identity provider's rules (30), SCIM (31), the sign-in flow and OpenAPI (32) and
    AI (33) are ported. Still deferred: SAML, the authorization server (30), Kafka, RFC 9421, OTLP and releases.

## 24. Feature flags: a client trait, OpenFeature as an adapter

- **Date**: 2026-12-20
- **Problem**: .NET and Node read flags through OpenFeature (`Microsoft.FeatureManagement` / `@openfeature/server-sdk`)
  over the Tars catalog. Rust's `open-feature` crate is at 0.3, with a global singleton API.
- **Options**:
  - A. `tars-feature-flags` holds the catalog, store, resolution and guards over its own `FeatureClient` trait, which
    `FeatureFlags` implements; `tars-feature-flags-openfeature` adds the provider and an `OpenFeatureClient`. Apps
    without OpenFeature don't pull it in; apps with it can swap the provider.
  - B. One crate built on `open-feature`. Simpler, but every app takes a 0.x dependency and its singleton.
  - C. No OpenFeature. Loses parity with .NET and Node.
- **Chosen**: ⭐ **A**, the building-block shape the other families have (core + adapter crate).

## 25. Communication: e-mail as contract plus adapters, Telegram over reqwest

- **Date**: 2026-12-20
- **Problem**: Node has `tars-email` (contract + logging sender), `tars-email-smtp` (nodemailer) and `tars-telegram` (a
  Bot API client over `fetch`). Rust has lettre for SMTP and several Telegram frameworks (`teloxide`, `frankenstein`).
- **Options**:
  - A. `tars-email` with the `EmailSender` trait and the logging sender, `tars-email-smtp` over lettre; `tars-telegram`
    a small Bot API client over reqwest behind a `TelegramClient` trait, with the Node package's error
    classification and helpers.
  - B. As A, but Telegram over `teloxide`. A whole bot framework (dispatcher, handlers) for the handful of calls Tars
    exposes, and its own error model instead of permanent/transient.
  - C. One crate with SMTP inside. Every app that only logs e-mails builds lettre.
- **Chosen**: ⭐ **A**. Same split and same behavior as Node; another e-mail provider is one `impl EmailSender`, and a
  fake bot is one `impl TelegramClient`.

## 26. Realtime on axum, backplane and replay as ports

- **Date**: 2026-12-20
- **Problem**: realtime needs SSE and WebSocket endpoints, a hub that matches targets, replay on reconnect and a
  backplane between instances (Redis pub/sub in .NET and Node). Frames must match the vectors byte for byte, payload
  key order included, and `serde_json` sorts object keys by default.
- **Options**:
  - A. `tars-realtime` with the hub, the `Backplane` and `ReplayStore` traits (in-memory defaults) and both endpoints
    on axum, writing the SSE frames itself; `tars-realtime-redis` as the Redis adapter. Turn on `serde_json`'s
    `preserve_order` for the workspace.
  - B. As A, but SSE through `axum::response::Sse`. Its event fields and keep-alive come in its own format, not the
    spec's exact frames.
  - C. Hub only, endpoints left to apps. Each app would re-implement admission, replay and close codes.
- **Chosen**: ⭐ **A**. `preserve_order` changes no other crate's output (the workspace tests pass with it) and keeps an
  app's payload as it wrote it. Backpressure counts queued messages rather than bytes (Node counts 1 MiB).

## 27. gRPC: a framework-free contract crate and a tonic adapter

- **Date**: 2026-12-20
- **Problem**: the status mapping and `grpc-status-details-bin` must produce the exact bytes .NET and Node write. tonic
  is Rust's gRPC framework; `tonic-types` encodes the rich error model, and code generation needs `protoc` unless a
  Rust compiler of `.proto` files is used.
- **Options**:
  - A. `tars-grpc` writes and reads the few protobuf fields by hand (as Node does), no dependency;
    `tars-grpc-tonic` adds `Status` conversions, a server layer for context/user/tenant and a client interceptor. The
    example compiles the .NET `orders.proto` with `protox` + `tonic-prost-build`.
  - B. One crate on tonic and `tonic-types`. Every gRPC-free use of the mapping (another framework, a gateway) pulls in
    tonic.
  - C. As A, but code generation with `protoc`. Every machine and CI job needs the binary.
- **Chosen**: ⭐ **A**. The vectors check the bytes; `protox` keeps the build pure Rust.

## 28. Data adapters: the outbox core without a database, one crate per database

- **Date**: 2026-12-20
- **Problem**: decision 20 put the outbox on PostgreSQL only, in `tars-data` itself. SQLite, MySQL and MongoDB were
  deferred, and the relay was tied to `PgPool`.
- **Options**:
  - A. `tars-data` keeps the relay, its options and the row helpers over an `OutboxStore` trait; `tars-data-postgres`,
    `-sqlite`, `-mysql` and `-mongodb` each write rows on their own transaction type and implement the trait. An app
    builds only the driver it uses.
  - B. One crate with cargo features per database. Fewer crates, but the API changes with features and the docs show
    types that may not be compiled in.
  - C. `sqlx::Any` over every SQL database. Loses the per-database lease (`SKIP LOCKED`, `RETURNING`) and MongoDB.
- **Chosen**: ⭐ **A**, as Node's `tars-data` / `tars-data-sql` / `tars-data-mongodb`. The transaction stays explicit
  (decision 20). MySQL's inbox catches the duplicate key instead of counting rows, since sqlx connects with
  `CLIENT_FOUND_ROWS`.

## 29. Passkeys: the rules in the core, the WebAuthn checks in an engine on RustCrypto

- **Date**: 2026-12-20
- **Problem**: passkeys need WebAuthn parsing and signature checks. The main Rust library, webauthn-rs, links
  OpenSSL and keeps its own credential and state types, while spec/passkeys.md stores the raw COSE key and the WebAuthn
  JSON options, as .NET and Node do.
- **Options**:
  - A. `tars-passkeys` holds the service, the ports and the spec's rules (as Node's `tars-passkeys`), and
    `tars-passkeys-rustcrypto` is a `PasskeyEngine` written on p256, ed25519-dalek, rsa and ciborium.
  - B. An engine over webauthn-rs: OpenSSL on every build (Windows included), and its types converted to and from
    the stored COSE key.
  - C. No engine port: one crate. Replacing the cryptography would mean replacing the rules too.
- **Chosen**: ⭐ **A**. With attestation `none` the engine reads but does not check the attestation statement. A
  webauthn-rs engine can still be added behind the same trait.

## 30. Identity provider: the spec's rules and the resource server, not the authorization server

- **Date**: 2026-12-20
- **Problem**: spec/identity-provider.md is a full OAuth 2.1 and OpenID Connect provider (authorization code, PAR,
  device flow, token exchange, DPoP, mutual TLS, dynamic registration, metadata documents, consent, interactions).
  .NET builds it on OpenIddict and Node on oidc-provider. Rust has no comparable server library.
- **Options**:
  - A. Port the checkable rules (every vector) and the resource server side (RFC 9728 metadata, the challenge, DPoP
    proofs), and leave the authorization server out until a library exists or there is a reason to own one.
  - B. Write the authorization server from scratch: thousands of lines of security-critical protocol code with no
    library under it, for a service the .NET or Node one already provides on the same tokens.
  - C. Nothing until B is affordable.
- **Chosen**: ⭐ **A**. A Rust service can be a resource server of a .NET or Node provider today (same tokens, same
  JWK Set), which is what an MCP server written in Rust needs. A server adapter can come later behind these rules.

## 31. SCIM: typed resources, PATCH on their JSON, one router behind the user context

- **Date**: 2026-12-20
- **Problem**: SCIM PATCH is defined on the resource's JSON (paths, value filters, case-insensitive names), while
  stores want typed users and groups.
- **Options**:
  - A. As Node: `ScimUser` and `ScimGroup` for stores; PATCH turns the resource into its SCIM JSON, applies the
    operations there and reads the result back, so the attributes the service provider doesn't keep are dropped the
    same way on every write.
  - B. Stores keep SCIM JSON. Simpler here, but every application then parses SCIM itself.
  - C. A typed PATCH per attribute. Much more code for the same vectors.
- **Chosen**: ⭐ **A**. The endpoints are one axum router nested under the base path, reading the `User` that
  `UserContextLayer` sets and checking the `scim` scope itself, so its 401 and 403 are SCIM error bodies.

## 32. The sign-in flow and the OpenAPI helpers

- **Date**: 2026-12-20
- **Problem**: decisions 13 and 16 deferred the sign-in flow (refresh tokens, magic links, revocation, the endpoints)
  and the OpenAPI helpers. Both are now wanted, as building blocks that bind to no particular user store or generator.
- **Options**:
  - A. As Node: stores as traits with memory ones in tars-identity, the endpoints in their own crate over flows the
    application supplies as async closures, and `with_tars_errors` over the document as `serde_json::Value`.
  - B. Everything in tars-identity. One crate fewer, but tars-identity would depend on tars-user-context, which
    depends on it.
  - C. A `utoipa` modifier for OpenAPI. Shorter for utoipa users; excludes aide and hand-written documents.
- **Chosen**: ⭐ **A**. `tars-identity-endpoints` keeps the paths, bodies, limits and delivery modes of .NET and
  Node; refresh tokens keep their `{id}:{secret}` format and uppercase SHA-256 hashes. `UserContextLayer::revocation`
  is the Rust `revocationCheck`.

## 33. AI: neutral clients, Gemini over reqwest, MCP permissions as calls

- **Date**: 2026-12-20
- **Problem**: Node's `tars-ai` has neutral chat and speech clients with a Gemini adapter, and `tars-ai-mcp` filters
  an MCP server's tools by permission. Rust has no official Gemini SDK, and rmcp's servers are a `ServerHandler` trait.
- **Options**:
  - A. `tars-ai` traits; Gemini over reqwest, the wire mapped by hand as Node does; for MCP, `McpPermissions` whose
    `filter` and `check` the application's handler calls, and `tool_result` for errors.
  - B. A multi-provider crate (`genai`, `rig`) under the traits. Many providers at once, but their request model
    hides Gemini's thought signatures and speech.
  - C. Wrap any `ServerHandler` in an MCP middleware. Transparent, but it must forward every method of a trait that
    grows with the protocol.
- **Chosen**: ⭐ **A**. The same requests and classification as Node, checked against a fake server; MCP stays two
  explicit calls instead of Node's patch of the SDK's private handlers.
