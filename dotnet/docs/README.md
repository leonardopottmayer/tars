# Pottmayer.Tars Documentation

This folder gathers the functional documentation of the `Pottmayer.Tars` framework, organized by project family. The structure is designed to allow two reading modes:

- capability-oriented reading: "I want to configure identity, data, localization, multitenancy, web"
- reference-oriented reading: "I want to know which package contains a contract, an `AddTars*`, an option or an adapter"

## How to navigate

- [Core](./core/overview.md): primitives, mediator, CQRS, DDD and localization
  - [Localization](./core/localization.md): `IMessageProvider`, `IMessageSource`, `InMemoryMessageSource`, `.resx`, `IStringLocalizer`, `appsettings`
- [Caching](./caching/overview.md): abstractions, memory, redis, serializer, key builder
  - [Scenarios and testing](./caching/scenarios.md): memory-only, Redis-only, read-through cache, invalidation, faking `ICacheStore`
- [Authorization](./security/authorization/overview.md): per-action permissions declared in code, roles and allow/deny grants as patterns, cached checker, feature-aware gate, mediator behavior and MVC filter
- [Feature Flags](./feature-flags/overview.md): global switches declared in code with defaults and parents, startup validation, cached service, application-owned store, `[RequiresFeature]`
- [Messaging](./messaging/overview.md): integration events, in-process event bus, handler scanning, broker-ready contracts
  - [Broker transports](./messaging/brokers.md): portable routing model, subscriptions, per-broker capability matrix, MassTransit over RabbitMQ and Kafka, reusable topology steps, transactional outbox
  - [Multi transport](./messaging/multi-transport.md): several transports in one process, the composite bus and event-to-transport map (with fan-out), the two-plane (event backbone + work queue) architecture
  - [Configuration](./messaging/configuration.md): `Tars:Messaging:RabbitMq`, `Tars:Messaging:Kafka`, `Tars:Messaging:Broker`, binders and local development
  - [Transactional Outbox](./messaging/outbox.md): `Pottmayer.Tars.Messaging.EntityFrameworkCore`, in-process outbox table, per-database relay, at-least-once delivery
- [Communication](./communication/overview.md): e-mail sending, logging fake and MailKit SMTP provider behind one contract, plus the Telegram Bot API transport
  - [Telegram](./communication/telegram.md): `ITelegramClient`, inline keyboards, long polling vs webhook, permanent/transient failures, media download
  - [Configuration](./communication/configuration.md): `Tars:Communication:Email:Smtp`, MailKit options, local Mailpit, `Tars:Communication:Telegram`
  - [Scenarios and testing](./communication/scenarios.md): environment-selected email provider, Telegram polling, faking `IEmailSender`/`ITelegramClient`
- [AI](./ai/overview.md): chat-completion with tool calling behind one contract, provider selected per call via keyed factory, model and API key per request, permanent/transient failures, Gemini provider
  - [Configuration](./ai/configuration.md): `Tars:Ai:Chat:Gemini`, the `AddTarsAiChat*`/`AddTarsAiClientFactory` registrations, the per-user key pattern
  - [Scenarios and testing](./ai/scenarios.md): single-tenant vs per-user keys, several providers in one host, faking `IAiChatCompletionClient`
  - [MCP](./ai/mcp.md): `AddTarsMcpPermissions()` filters the tools by `[RequiresPermission]`, `Unwrap()` turns a `Result` into a tool result or error, `TarsMcpJson.SerializerOptions` keeps nulls in structured content
- [Data](./data/overview.md): contracts, contexts, pipelines, unit of work, unified EF Core + Dapper, multi-database, domain events
  - [Configuration (Relational)](./data/configuration.md): appsettings, multi-database, multitenancy, custom resolver
  - [Contracts and UoW](./data/pipelines-and-uow.md): `IUnitOfWork`, `IDataContext`, repositories, `QueryParams`, domain events
  - [Data, Multitenancy and Multi-Database](./data/multitenancy-and-multi-database.md): complete guide to logical keys, connection resolution, per-scenario combinations and cross-database transaction coordination
  - [MongoDB provider](./data/document-mongodb.md): the document axis — registration, transactions/unit of work, repositories, multitenancy and coexistence with relational
  - [Future paradigms](./data/future-paradigms.md): CosmosDB, Key-Value, Search
- [Multitenancy](./multitenancy/overview.md): tenant context, resolution pipeline, catalog, store, per-tenant execution
  - [Resolvers](./multitenancy/resolvers.md): all built-in resolvers and how to create a custom one
  - [Catalog and Store](./multitenancy/catalog-and-store.md): `ITenantCatalog`, `ITenantStore`, implementations
  - [Per-tenant execution](./multitenancy/execution.md): `ITenantExecutionRunner`, workers, jobs, manual scope
  - [ASP.NET Core](./multitenancy/aspnetcore.md): middleware, HTTP resolvers, pipeline order, filters
  - [Data isolation](./multitenancy/data-isolation.md): `ITenantConnectionStringProvider`, `ITenantSchemaProvider`, strategies
  - [Configuration](./multitenancy/configuration.md): appsettings, full DI, scenarios
  - [Data, Multitenancy and Multi-Database](./data/multitenancy-and-multi-database.md): how to combine tenant resolution with data resolution, multiple databases and transactions
- [Observability](./observability/overview.md): OpenTelemetry traces/metrics/logs over OTLP, native `ILogger` or Serilog, correlation id
  - [Configuration](./observability/configuration.md): `Tars:Observability`, the canonical composition order, every `AddTars*` method
  - [Logging](./observability/logging.md): native `ILogger` vs the Serilog provider, correlation across both
- [Web](./web/overview.md): HTTP envelopes, error mapping, exception filter, wrapping and pagination
  - [HTTP packages and configuration](./web/http.md): DI, appsettings, per-scenario composition
  - [HTTP Error Mapping](./web/error-mapping.md): `IHttpErrorMapper`, `DefaultHttpErrorMapper`, `HttpExceptionFilter`
  - [Response Wrapping](./web/response-wrapping.md): controllers, Minimal APIs, attributes and metadata
  - [Result Extensions and pagination](./web/result-extensions.md): `ToHttpResult()` and `WritePaginationHeaders()`
  - [Idempotency-Key](./web/idempotency.md): safe retries of `POST` and `PATCH`, scoped to the caller, over any `ICacheStore`
  - [Rate limits](./web/rate-limiting.md): named policies per caller over any `ICacheStore`, with the IETF RateLimit fields
  - [Health checks](./web/health.md): `/health/live` and `/health/ready` in health+json, with checks for databases and Redis
  - [Webhooks](./web/webhooks.md): Standard Webhooks and RFC 9421 signatures, the signature algorithms, sending through your database on the retry schedule, receiving with duplicate detection
  - [Realtime](./web/realtime.md): server push over Server-Sent Events and WebSocket, targets and groups, replay on reconnect, an in-memory or Redis backplane
  - [gRPC](./web/grpc.md): Tars errors as gRPC statuses with `google.rpc` details, permissions, correlation id and tenant on calls
- [Security / Identity](./security/identity/overview.md): JWT, refresh token, revocation, magic link, API key, OAuth, HTTP transport
  - [Configuration](./security/identity/configuration.md): appsettings, all modes and scenarios
  - [Registration scenarios (DI)](./security/identity/scenarios.md): from minimal to complete
  - [Authentication flows](./security/identity/authentication-flows.md): `IPasswordAuthenticator`, magic link, API key, refresh
  - [Endpoints](./security/identity/endpoints.md): built-in and custom endpoints, and tests with cURL
  - [Token delivery](./security/identity/token-delivery.md): header, cookie, body, hybrid, custom transport
  - [OAuth](./security/identity/oauth.md): Google, GitHub, Microsoft and external providers
- [Security / Identity provider](./security/identity-provider/overview.md): Tars as an OAuth 2.1 / OpenID Connect provider, the interactions, the stores, the OpenIddict engine
- [Security / Identity provider / SAML](./security/identity-provider/saml.md): single sign-on for applications that speak only SAML 2.0, through the same interactions and session
- [Security / SCIM](./security/scim/overview.md): company directories (Entra ID, Okta) provisioning users and groups over SCIM 2.0, the stores, the filters, PATCH
- [Security / Passkeys](./security/passkeys/overview.md): WebAuthn sign-in with device keys, the ceremonies, the engine seam, Fido2NetLib
- [Security / TOTP](./security/totp/overview.md): authenticator-app second factor, enrollment, no replay, recovery codes, the engine seam, Otp.NET
- [User Context](./user-context/overview.md): user resolution from claims
  - [Typed system](./user-context/typed-context.md): `IUserContext<TUser>`, claim mapping, resolver, fallback provider
  - [Claims system](./user-context/claims-context.md): `IUserContext`, `AsyncLocalUserContextAccessor`, middleware, workers, Blazor
  - [Configuration](./user-context/configuration.md): appsettings, `UserContextOptions`, lifetimes, fallback
  - [Registration scenarios (DI)](./user-context/scenarios.md): from minimal to complete
  - [Testing](./user-context/testing.md): direct injection, DI, integration, reusable helpers
- [Reference](./reference/package-matrix.md): global maps, application blueprint and crosswalk with the example apps
  - [Package taxonomy](./reference/taxonomy.md): the four levels (Abstractions, Runtime, Provider, Host Integration) and naming rules
  - [Coding conventions](./reference/conventions.md): code-level idioms — `Options` vs `Configuration`, one-method-per-registration DI, `TryAdd`/override, `AddTars*`/`AddTarsKeyed*` naming, fail-fast at startup
  - [Publishing](./reference/publishing.md): how releases publish the NuGet packages to GitHub Packages, and the package deletion script

## Architectural principles of the repository

The repository is organized to separate:

- agnostic packages: rules, contracts, reusable services, builders and components that work outside ASP.NET Core
- `*.AspNetCore` packages: middleware, endpoints, filters, `HttpContext` read/write, HTTP pipeline integration

In practical terms:

- `Pottmayer.Tars.Core.Localization` contains the message runtime
- `Pottmayer.Tars.Core.Localization.AspNetCore` integrates per-request culture and `IStringLocalizer`
- `Pottmayer.Tars.Web.Http` contains the framework's HTTP core
- `Pottmayer.Tars.Web.Http.AspNetCore` contains the MVC and Minimal API filters
- `Pottmayer.Tars.Web.Http.OpenApi` describes the envelopes in an OpenAPI document
- `Pottmayer.Tars.Web.Http.Idempotency.AspNetCore` makes `POST` and `PATCH` safe to retry with `Idempotency-Key`
- `Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore` limits callers per endpoint, with the `RateLimit` fields and `429`
- `Pottmayer.Tars.Web.Http.Health.AspNetCore` maps liveness and readiness on ASP.NET Core's health checks
- `Pottmayer.Tars.Security.Identity` contains the identity core
- `Pottmayer.Tars.Security.Identity.AspNetCore` contains the endpoints and HTTP transport
- `Pottmayer.Tars.UserContext` contains the agnostic user resolution
- `Pottmayer.Tars.UserContext.AspNetCore` contains the `HttpContext`-based accessor
- `Pottmayer.Tars.Multitenancy` contains the tenant pipeline
- `Pottmayer.Tars.Multitenancy.AspNetCore` contains the middleware and HTTP resolvers

## Example applications used as a baseline

This documentation was cross-checked against two real consumers of the framework:

- `pottmayer-pandora/pandora-app-backend`
- `roberto/roberto-backend`

They are especially important because they show:

- real DI composition through the application's adapters
- real configuration in `appsettings`
- combined use of `Data`, `Identity`, `UserContext`, `Caching` and web concerns
- multitenancy in a complete host in the case of `Roberto`

See [Example Apps Crosswalk](./reference/example-apps-crosswalk.md) to locate each capability in those consumers.

## What is out of scope for this folder

- business documentation of the consumer apps
- deployment tutorial
- version migration guide

## Legacy documents

The `docs/presentation` folder was kept only as a bridge for the `Presentation.Rest` -> `Web.Http` rename. For current documentation, always prefer `docs/web`.
