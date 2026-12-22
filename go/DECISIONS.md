# Decisions (Go)

Every choice made while writing the Go implementation, for review. Each entry: the problem, the options with their
trade-offs, the one chosen (⭐) and why. All dated 2026-12-19 unless marked otherwise.

## 1. Module layout

**Problem.** Go versions and downloads by module. The families have very different dependencies (Redis, RabbitMQ,
Kafka, MongoDB, gRPC, OpenTelemetry), and the layout decides how many modules a consumer resolves and how many tags a
release creates.

- **A. One module** (`go/go.mod`), one package per family. One version, one tag per release, one `go.sum`. A consumer's
  `go.mod` lists every dependency of the module, but Go only downloads and builds those of the packages it imports
  (module graph pruning, Go ≥ 1.17).
- **B. A module per family** with a `go.work`, like the npm packages. Each family versioned on its own, minimal
  `go.mod` for consumers; but dozens of tags per release, inter-module `replace`/version bumps, and much more release
  tooling.
- **C. A module for the core plus one per heavy adapter** (redis, rabbitmq, kafka, mongodb, grpc). Fewer modules than
  B, but still multi-tag releases and cross-module version pinning.

**Chosen: A ⭐.** Same "one implementation, one version" model as `dotnet-v*` and `node-v*`, the least release
machinery, and pruning keeps unused adapters out of a consumer's build. Revisit with C if a consumer complains about
the size of `go.mod`.

## 2. Module path, tags and releases

**Problem.** The other implementations release with `dotnet-v*` and `node-v*` tags through semantic-release. The Go
toolchain only resolves a module in a subfolder from tags prefixed with that folder.

- **A. Path `github.com/leonardopottmayer/tars/go`, tags `go/vX.Y.Z`**: what `go get` needs; breaks the `<lang>-v*`
  naming pattern of the repository.
- **B. Tags `go-vX.Y.Z`** like the others: consistent, but `go get` can't resolve them; consumers would need
  pseudo-versions.
- **C. A vanity path** (`tars.pottmayer.dev/go`) with a redirect: nicer import path, but a server to maintain.

**Chosen: A ⭐.** The only option that works with the Go proxy without infrastructure. The release workflow (a
semantic-release for `go/`, writing `go/CHANGELOG.md` and tagging `go/vX.Y.Z`, like `release-node.yml`) is **deferred**:
it pushes to `main` with the release bot, so it should be added in its own reviewed change; Go needs no package upload,
a tag is a release.

## 3. Go version

**Problem.** The minimum Go version in `go.mod` limits who can use the module and which standard library features the
code can use. The dependencies set a floor too.

- **A. 1.25**: one release older, but the current OpenTelemetry Go (v1.48, contrib v0.73) requires 1.26, so it would
  mean pinning OpenTelemetry to older releases and staying behind on its fixes.
- **B. 1.26** (the installed toolchain, and what OpenTelemetry requires): `http.ServeMux` patterns, `log/slog`,
  `testing/synctest`, current OpenTelemetry.
- **C. 1.22**: the oldest with mux patterns; out of support.

**Chosen: B ⭐** (first written as A, changed when the observability family pulled OpenTelemetry in).

## 4. Error model

**Problem.** .NET and Node throw a `TarsError` whose type decides the status. Go returns errors.

- **A. One `*core.Error` struct** (type, code, detail, field errors, cause) found with `errors.As`; anything else is
  unexpected. Mirrors the other implementations one-to-one and wraps with `%w`.
- **B. Sentinel errors per code** (`var ErrNotFound = ...`) with `errors.Is`: idiomatic for fixed errors, but the code and
  detail of an application error are data, not identity.
- **C. A `Result[T]` type**: foreign to Go.

**Chosen: A ⭐.**

## 5. Request context

**Problem.** Node keeps the correlation id, the user and the tenant on `AsyncLocalStorage`, .NET on scoped services. Go
has no ambient storage.

- **A. `context.Context` values**, set by `net/http` middleware and gRPC interceptors, read with `requestcontext.From(ctx)`,
  `usercontext.From(ctx)`, ... The Go way; every function that needs them takes a `ctx`.
- **B. Goroutine-local storage** (via runtime hacks): no.

**Chosen: A ⭐.** The package is named `requestcontext` (not `context`) to avoid shadowing the standard library.

## 6. Configuration

**Problem.** .NET binds `IConfiguration`, Node validates environment variables with Zod. Go needs typed configuration
from the same `TARS__SECTION__KEY` variables.

- **A. `github.com/caarlos0/env`** behind a two-function `config.Load[T]`: struct tags, nested prefixes, required values,
  defaults, durations; plus an optional `Validate() error`. Small, maintained, no transitive dependencies.
- **B. Viper**: files, flags and env, but heavy and with many transitive dependencies.
- **C. Our own reflection walker**: no dependency, ~150 lines to maintain.

**Chosen: A ⭐.**

## 7. Dependency injection

**Problem.** .NET has `AddTars*` per registration; Node has `tars-di` descriptors with Awilix and NestJS adapters. Go
programs wire dependencies by hand.

- **A. No container**: every family has `New...(Options)` constructors; the application wires them in `main`.
- **B. Adapters for `uber-go/fx` or `google/wire`**: matches "works with a container" in Node, but few Go services use
  one, and each adapter is code to keep in step.

**Chosen: A ⭐.** There is no `di` package. The one-registration-per-item rule becomes one constructor per item.

## 8. HTTP integration

**Problem.** Node ships adapters for Express, Fastify, NestJS and Next.js. Go has the standard library and routers on
top of it (chi, gorilla), plus frameworks with their own context (gin, echo, fiber).

- **A. `net/http` only**: middleware `func(http.Handler) http.Handler` and helpers on `http.ResponseWriter`; chi and
  gorilla use them as they are, gin and echo through their `net/http` wrappers.
- **B. A sub-package per framework** (gin, echo, fiber): more surface, more dependencies.

**Chosen: A ⭐.** Framework adapters can come when an application needs one.

## 9. CI

**Problem.** The Go job must fail on unformatted code, suspicious constructs and failing tests, in the style of
`ci-dotnet.yml` and `ci-node.yml`.

- **A. `gofmt -l`, `go vet`, `go build`, `go test -race`**, with the same service containers as Node for the
  integration tests.
- **B. A plus golangci-lint**: more checks, but another pinned tool and its configuration to agree on.

**Chosen: A ⭐.** golangci-lint can be added later without code changes.

## 10. Handlers and request validation

**Problem.** Node validates with any Standard Schema library and throws; .NET uses FluentValidation and data
annotations. Go handlers write responses and have no exceptions.

- **A. `web.HandlerFunc` returns an `error`**, answered as Problem Details; a request body validates itself through a
  `Validatable` interface (`Validate() []core.FieldError`). No dependency; the application may call any validator inside
  `Validate`.
- **B. Integrate `go-playground/validator`**: struct tags, but its error messages and JSON pointers need a mapping layer
  and it becomes a dependency of every HTTP service.
- **C. Write errors directly** (`web.WriteError(w, r, err)` in every branch): no adapter, but every handler repeats it.

**Chosen: A ⭐**, with `Options.WriteError` still available for C-style code.

## 11. Logging and telemetry

**Problem.** Node logs with pino and .NET with `ILogger`; both send logs over OTLP with the correlation id. Go has
several logging libraries.

- **A. `log/slog`** (standard library) bridged to OpenTelemetry with `otelslog`, plus a `slog.Handler` wrapper that adds
  `tars.correlation_id`; exporters from `autoexport` (the `OTEL_*` variables).
- **B. zap or zerolog**: faster, but a dependency the application may not use, and every Tars package would log through it.
- **C. No logging integration**: leaves the correlation id out of logs, against spec/headers.md.

**Chosen: A ⭐.** Tars packages log through `slog` so any handler (zap, zerolog have slog handlers) receives them.

## 12. JOSE / JWT library

**Problem.** Verifying (and later issuing) ES256 access tokens, JWKS and DPoP proofs needs JWS and JWK support. Node
uses `jose`, .NET `Microsoft.IdentityModel`.

- **A. `github.com/go-jose/go-jose/v4`**: JWS, JWK/JWKS, JWT claims validation with leeway; small, maintained (used by
  Dex, Kubernetes ecosystem). JWKS discovery and caching are ~100 lines of ours.
- **B. `lestrrat-go/jwx/v3`**: everything including a refreshing JWKS cache, but a much larger API and dependency tree.
- **C. `golang-jwt/jwt/v5` + `MicahParks/keyfunc`**: popular, but two libraries and no JWK generation/thumbprints for the
  identity provider.

**Chosen: A ⭐.**

## 13. Messaging API shape

**Problem.** Node's bus is `bus.publish(definition, data)` with a typed definition; .NET is MassTransit-style consumers
resolved from DI. Go methods can't have type parameters.

- **A. Typed event declarations `messaging.Event[T]` and generic functions** `messaging.Publish(ctx, bus, event, data, opts)`
  / `messaging.Subscribe(bus, event, pattern, handler)`: payloads are typed at compile time, handlers are plain functions.
- **B. Untyped bus methods** (`bus.Publish(ctx, name, any)`): simpler signatures, no compile-time payload types.
- **C. MassTransit-style consumer interfaces** registered per type: closest to .NET, but needs reflection and a registry.

**Chosen: A ⭐.**

## 14. Broker clients

**Problem.** RabbitMQ and Kafka each have several Go clients.

- RabbitMQ: **A. `rabbitmq/amqp091-go`** (the official one, maintained by the RabbitMQ team) ⭐; B. `wagslane/go-rabbitmq`
  (adds reconnection on top of A, smaller community).
- Kafka: **A. `twmb/franz-go`** (pure Go, complete protocol, consumer groups, admin API) ⭐; B. `confluent-kafka-go`
  (librdkafka like Node, but cgo: harder cross-compiling and static builds); C. `segmentio/kafka-go` (pure Go, slower
  release pace, weaker group handling).

**Chosen: A for both ⭐.** amqp091-go does not reconnect by itself: the transport doesn't either (marked `ponytail:` in
the code; `Check` reports the dropped connection so the orchestrator restarts the service). A reconnect loop is the
upgrade path.

## 15. MassTransit envelope

**Problem.** spec/events.md lists a third wire format, the MassTransit envelope, and says implementations outside
.NET support it only when they need to talk to MassTransit services. Node doesn't ship it.

- **A. Defer**: Tars envelope and CloudEvents only, like Node; the `Format` interface lets an application add it.
- **B. Implement it now**: needs the per-event .NET type URN configuration and has no vectors to test against.

**Chosen: A ⭐.**

## 16. SQL access

**Problem.** Node ships connectors for a dozen drivers and ORMs; .NET uses EF Core. Go has `database/sql` and ORMs
on top of it (GORM, ent, sqlc output, sqlx, bun), plus pgx's own API.

- **A. `database/sql` only**: the unit of work holds a `*sql.Tx` on the context; GORM, sqlx, bun and sqlc code can run on
  the same `*sql.DB`/`*sql.Tx`. Any driver; five dialects for the shared tables.
- **B. pgx native + per-ORM adapters**: faster on PostgreSQL, but one adapter per library, as in Node.
- **C. GORM only**: popular, but forces an ORM on every service.

**Chosen: A ⭐.** Adapters for a specific ORM come when an application needs one.

## 17. Shipping the shared DDL

**Problem.** spec/sql is the one copy of the shared tables; packages ship it. `go:embed` can't read outside the module
folder (`go/`).

- **A. Copies in `data/sqldb/sql`, made by `go generate`** (a small `internal/copysql` program), checked in CI with
  `go generate ./... && git diff --exit-code`, so they can't drift.
- **B. Read `../spec/sql` at run time**: doesn't work for consumers of the module (only the module folder is downloaded).
- **C. Move spec/sql into `go/`**: breaks .NET and Node.

**Chosen: A ⭐.**

## 18. MongoDB driver

**Problem.** The MongoDB outbox and inbox need a driver.

- **A. The official `go.mongodb.org/mongo-driver/v2`** ⭐: sessions and transactions on the context.
- **B. Community drivers** (qmgo, mgm): wrappers over A.

**Chosen: A ⭐.**

## 19. HTTP Message Signatures (RFC 9421)

**Problem.** The webhook profile needs RFC 9421 signing and verifying, plus Content-Digest (RFC 9530) and the
structured-field dictionaries the headers use.

- **A. Write it** (`httpsignatures`, ~500 lines with the structured-field subset), as Node did: exactly the
  components, errors and verification order of spec/webhooks.md, tested on the RFC's own examples.
- **B. A library** (`yaronf/httpsign`, `remitly-oss/httpsig-go`): less code, but their component support, `@query-param`
  encoding and error cases differ from the vectors, and the profile checks (required components, tolerance, tag)
  would still be ours.
- **C. Wrap a library and patch around it**: the worst of both.

**Chosen: A ⭐.** The vectors pin the behavior byte for byte; owning the code is the shortest way to match them.

## 20. RSA-PSS keys

**Problem.** RFC 9421's `test-key-rsa-pss` is a PKCS#8/SPKI key under the `id-RSASSA-PSS` OID, which Go's `crypto/x509`
refuses (it reads RSA keys only under `rsaEncryption`).

- **A. Unwrap the PKCS#1 key from the PKCS#8/SPKI envelope by hand** (`encoding/asn1`, 40 lines), then use `crypto/rsa`.
- **B. Accept only `rsaEncryption` keys**: fails the RFC vectors and keys other stacks export.
- **C. A third-party PKCS#8 parser**: a dependency for 40 lines.

**Chosen: A ⭐.** The PSS parameters in the envelope are ignored: the algorithm (SHA-512, salt 64) comes from
`rsa-pss-sha512`, as in .NET and Node.

## 21. Webhook dispatcher concurrency

**Problem.** A batch of leased deliveries goes to many endpoints; how much runs at once?

- **A. The whole batch in goroutines**, bounded by `BatchSize` (50), as Node does with `Promise.all`.
- **B. A worker pool with a per-endpoint limit**: fair to slow receivers, more code and options.
- **C. One at a time**: one slow endpoint stalls everything.

**Chosen: A ⭐**, marked with a `ponytail:` comment; B when one receiver can't take a batch.

## 22. Interop tests

**Problem.** The brief asks Go to join the cross-language tests. Node already tests against the .NET examples.

- **A. Go against the .NET examples** (`TARS_DOTNET_*_EXAMPLE`, built in `ci-go.yml`), both directions; Go ↔ Node
  follows, since both pass against .NET and the same vectors.
- **B. Go against both .NET and Node**: also builds the Node workspace in the Go job (pnpm, a second toolchain) for
  little extra coverage.
- **C. Vectors only**: misses transport details (headers, URLs, encodings) the vectors don't pin.

**Chosen: A ⭐.** Every Go example also has a Go-to-Go test that runs without .NET.

## 23. TOTP engine

**Problem.** Node and .NET put RFC 6238 behind an engine port with a library adapter (otpauth, Otp.NET).

- **A. RFC 6238 in the package with the standard library** (HMAC-SHA1, dynamic truncation: 15 lines), no port.
- **B. `pquerna/otp`**: the common Go library, but a dependency (and its own validation and drift rules to bypass)
  for 15 lines the vectors pin.
- **C. A port with an adapter, as in Node**: an interface with one implementation.

**Chosen: A ⭐.** The credential store stays a port (`totp.Store`): its conditional updates are what stop a replay,
and they belong to the application's database.

## 24. WebAuthn library

**Problem.** Passkeys need the WebAuthn checks (client data, RP ID hash, flags, COSE keys, signatures, attestation
`none`). Node wraps SimpleWebAuthn behind an engine port, .NET wraps Fido2.

- **A. `go-webauthn/webauthn`'s protocol layer** (`ParseCredential*ResponseBytes` + `Verify`), with the ceremony,
  owner and counter rules in the package: the options JSON is ours and stored as Node stores it.
- **B. Its high-level `webauthn.WebAuthn` API**: also needs a `User` adapter and session data, and rejects a stored
  credential whose backup-eligible flag it doesn't know (the spec's stored credential has none).
- **C. Write WebAuthn verification**: CBOR, COSE and attestation parsing; far too much to own.

**Chosen: A ⭐.** No engine port: one implementation. `Options.VerifyRegistration` and `Options.VerifySignIn` are public
for an application that keeps its own ceremony flow.

## 25. The identity provider engine and SAML

**Problem.** .NET's identity provider wraps OpenIddict and ITfoxtec, Node's wraps panva `oidc-provider` and samlify:
a full OAuth 2.1 / OpenID Connect authorization server (authorization code with PKCE, device flow, DPoP, mTLS, client
registration, consent, Client ID Metadata Documents) and a SAML IdP issuing signed assertions. Go has no library of
that reach that is maintained and spec-tight (`ory/fosite` is the closest, with its own storage model and no DPoP
or Client ID Metadata Documents; `crewjam/saml` is lightly maintained).

- **A. The rules now, the engine later**: `identityprovider` has every checkable rule of spec/identity-provider.md
  (PKCE, redirect URIs, client ID metadata URLs, device codes, DPoP, certificate binding, metadata URLs), `saml`
  reads AuthnRequests and checks redirect signatures, all against the vectors. The authorization server and the
  identity provider interop test are deferred.
- **B. Wrap `fosite` and `crewjam/saml`**: weeks of adapter work, and still no DPoP nor metadata documents; the
  result would differ from .NET and Node where the interop test looks.
- **C. Write the authorization server**: the largest and most security-sensitive piece of the ecosystem, written
  from scratch without the review the others got.

**Chosen: A ⭐.** A Go service signs users in with `identity` (tokens, refresh, magic links, passkeys, TOTP) and
trusts a .NET or Node identity provider through `usercontext`'s discovery; the rules are what a Go engine would be
built on, and what a Go resource server needs (DPoP, `cnf`, metadata URLs) already works.

**Update (2026-12-20): the engine.** Asked to build it, the choice was again between wrapping a library and writing
it:

- **A. Wrap `zitadel/oidc` (`op`)**: the most complete Go OP (code + PKCE, refresh, client credentials, device flow,
  token exchange, introspection, revocation), but no DPoP, PAR, dynamic registration, Client ID Metadata Documents,
  resource indicators or mTLS, an access token `typ` of `JWT` (spec/tokens.md needs `at+jwt`), and its own login
  callback in place of the interactions API: the adapter would replace half of it.
- **B. Wrap `ory/fosite`**: composable handlers with PAR, but no DPoP, token exchange or metadata documents, and
  five storage interfaces to implement for its model, not the spec's.
- **C. Write the engine in Go on the Tars building blocks**: `identity.Issuer` signs (the same key and JWK Set),
  the rules of this package check (PKCE, redirect URIs, DPoP, certificates, metadata URLs), and a four-method
  `Store` port keeps state, which `*caching.Cache` already implements (memory, Redis).

**Chosen: C ⭐.** Neither library speaks the profile the interop test checks, and the parts they would save (JWT
signing, PKCE) are the parts Tars already had. The libraries' value is the security review they got: the tests cover
the spec's failure cases (code and refresh token reuse, PAR and assertion replay, browser-bound interactions, DPoP on
UserInfo, an unregistered redirect URI never redirected to), and the interop test runs the code flow against .NET. The
SAML identity provider is written the same way on top of it; only XML signatures come from a library
(`russellhaering/goxmldsig`), behind the two-method `saml.XMLSigner` port, because exclusive canonicalization is not
something to write again.

## 26. SCIM endpoints

**Problem.** spec/scim.md is a filter grammar, PatchOp, and the `/scim/v2` Users and Groups endpoints over a store.

- **A. Filter, matching and PatchOp now; the endpoints later**: the vectors cover the first three, which are also the
  hard part.
- **B. Everything now**: the endpoints are mostly translation (JSON ↔ store, list paging, discovery documents), but
  have no vectors and no interop test to catch a difference.
- **C. Defer SCIM**: leaves the parser, the part every implementation gets wrong, unported.

**Chosen: A ⭐.** The endpoints come with the identity provider engine (decision 25), which is what provisions to.

**Update (2026-12-20).** The endpoints are done: `scim.Service` over a `scim.Store[T]` port (memory stores included,
a database store is the application's), and `scim.Handler` on `net/http`, as Node's `scimHandler` and .NET's
`MapTarsScim` do.

## 27. The gRPC example without protoc

**Problem.** The Orders example shares `orders.proto` with .NET and Node. Go normally generates code with `protoc` and
`protoc-gen-go`, which neither the repository's toolchain nor the Go CI has (.NET and Node compile the `.proto` at
build or load time).

- **A. Describe the `.proto` in Go** (`descriptorpb` + `protodesc`) and use `dynamicpb` messages with a hand-written
  `grpc.ServiceDesc`: no generated files, no extra tool; the descriptor is 20 lines and the interop test catches a
  mismatch.
- **B. Commit generated `orders.pb.go`**: the usual Go way, but needs `protoc` to regenerate and goes stale silently
  when the shared `.proto` changes.
- **C. `buf` in CI**: another tool to install and pin for one example.

**Chosen: A ⭐.** Only the example does this; `tarsgrpc` works with generated code like any interceptor.

## 28. AI (chat, speech, Gemini, MCP)

**Problem.** Node and .NET have `ai` (chat and speech clients as ports), a Gemini adapter (chat, streaming, tool calls,
speech synthesis) and MCP helpers (permissions on tools, Tars errors as tool errors). None of it is a cross-process
contract: there is no spec file and no vector.

- **A. Defer the AI family**: every family with a contract and vectors is done first; the Go SDKs
  (`google.golang.org/genai`, `modelcontextprotocol/go-sdk`) are usable directly meanwhile.
- **B. Port the ports only**: interfaces with no implementation.
- **C. Port everything now**: a Gemini adapter of 350 lines and MCP internals to wrap, with nothing to test it
  against but a live API key.

**Chosen: A ⭐.** The port and the Gemini adapter come together, when a Go service needs them.

**Update (2026-12-20).** Done as Node does it: `ai` holds the ports (streams are `iter.Seq2`), `ai/gemini` the
adapter on the REST API with `net/http` rather than `google.golang.org/genai` (the same wire mapping as Node and .NET,
which own their HTTP too, and no SDK types in the port), and `ai/mcp` a receiving middleware and a handler wrapper on
the official MCP Go SDK, which has the per-request hook Node had to reach into private fields for.
