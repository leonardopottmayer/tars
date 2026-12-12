# Tars for Node

The `@leonardopottmayer/tars-*` packages: the Node and TypeScript side of the Tars ecosystem. They follow the
same [spec](../spec/README.md) as the .NET packages in [`dotnet/`](../dotnet/README.md), so a Node service and a
.NET service read each other's errors, events, tokens and headers.

Every piece works in **Express, Fastify, NestJS and Next.js**, with or without a container (Awilix). Nothing is
written for one framework only: the core is plain TypeScript, and each framework gets a thin adapter.

## Packages (phase 0)

| Package | What it gives |
|---|---|
| `tars-core` | error codes (`Area.PascalCase`), error types and their status codes, Problem Details (RFC 9457), decimal strings |
| `tars-context` | the request context on `AsyncLocalStorage`: correlation id (`X-Correlation-ID`) and trace id (`traceparent`); adapters for Express, Fastify, NestJS and Next.js |
| `tars-config` | typed configuration from environment variables, validated at startup with Zod |
| `tars-di` | registration descriptors (token, factory, dependencies, lifetime); adapters for Awilix and NestJS. Without a container, call a family's factories directly |
| `tars-caching` | a cache contract with memory and Redis providers |
| `tars-observability` | OpenTelemetry traces, metrics and logs over OTLP, with the correlation id on the request span and on every log line |

Families after phase 0, in order: observability (done), HTTP, user context, messaging, data, security, multitenancy,
feature flags, communication, AI ([roadmap](../ROADMAP.md)).

## Observability

`tars-observability` starts the official OpenTelemetry SDK and ties it to `tars-context`: a request without
`traceparent` takes its trace id from the trace started here, its correlation id goes on the HTTP server span as
`CorrelationId` (the name the .NET packages use), and `correlationFields` adds it to every log line.

Configuration is the standard `OTEL_*` variables, which the .NET SDK reads too: `OTEL_SERVICE_NAME`,
`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_TRACES_EXPORTER` / `OTEL_METRICS_EXPORTER` /
`OTEL_LOGS_EXPORTER` (`none` turns a signal off), `OTEL_SDK_DISABLED`.

It has to start before the app imports what it instruments. Three ways:

- **No code**: `node --import @leonardopottmayer/tars-observability/register app.js`. It instruments what
  `TARS__OBSERVABILITY__INSTRUMENTATIONS` lists (default `http,undici`): `http`, `undici`, `express`, `fastify`,
  `nestjs`, `redis`, `pg`, `pino`. Install the package of each one you list besides `http` and `undici`
  (`@opentelemetry/instrumentation-express`, `@fastify/otel`, `@opentelemetry/instrumentation-nestjs-core`,
  `@opentelemetry/instrumentation-redis`, `@opentelemetry/instrumentation-pg`, `@opentelemetry/instrumentation-pino`).
- **Your own file**, for other instrumentations or options: call `startObservability({ instrumentations: [...] })` in
  it and load it with `node --import ./observability.js app.js`. Call `shutdown()` before exit to send what is buffered.
- **Next.js**: call `startObservability()` from `register()` in `instrumentation.ts` (see `examples/next`). Next.js
  creates its own spans; the correlation id goes on the route handler's span.

Logs: pino is the default (Fastify's own logger, and usable in NestJS). `pino({ mixin: correlationFields })` adds the
correlation id; the `pino` instrumentation adds `trace_id` and `span_id` and sends the logs over OTLP.

The example apps' observability tests run each app in its own Node with the register and a fake OTLP collector (Vitest's
module loader bypasses the instrumentation hooks), and check that the server span and the log line share the
correlation id and the trace id.

## Decisions

| # | Decision | Choice | Why |
|---|---|---|---|
| D1 | Registry | GitHub Packages (`npm.pkg.github.com`) | same place as the NuGet packages; one `read:packages` token installs both |
| D2 | Module format | ES modules only, Node 22.12+ | `require()` of ES modules works from Node 22.12, so a CommonJS app (NestJS) still loads them; one build |
| D3 | Build | `tsc` with project references | libraries need no bundler |
| D4 | Tests | Vitest | the conformance vectors in `spec/conformance/` are read the same way as in .NET |
| D5 | Monorepo | pnpm workspaces (`pnpm -r`) | a handful of packages needs no task runner |
| D6 | Versions | one version for every package, tag `node-v*` | the same lockstep as `dotnet-v*`; breaking changes release a minor while in `0.x` |
| D7 | Configuration schema | Zod 4 | the usual choice; a typed result from one schema |
| D8 | Framework proof | one minimal app per framework in `examples/`, tested in CI | a unit test of an adapter doesn't prove the framework loads it |

The baseline follows the devkit: Node 24 (`.nvmrc`), pnpm, strict TypeScript, ES modules.

## Layout

```
node/
  packages/<name>/       one folder per package: src/, test/, package.json, tsconfig.json
  examples/<framework>/  express, fastify, nest, next, awilix: each starts the app and calls it in a test
```

## Commands

Run from `node/`:

| Task | Command |
|---|---|
| install | `pnpm install` |
| build every package | `pnpm build` |
| test every package and example | `pnpm test` |
| lint (type check) | `pnpm lint` |

## Release

`release-node.yml` runs on every push to `main`: semantic-release (`node/.releaserc.json`) reads the commits since the
last `node-v*` tag, writes one version into every `packages/*/package.json` and `node/CHANGELOG.md`, tags `node-vX.Y.Z`,
and the packages go to GitHub Packages with the repository's `LICENSE`. Commits scoped `dotnet` or `dotnet/...` release
nothing here, and `node` or `node/...` nothing for .NET; unscoped and `spec` commits release both. While in 0.x a
breaking change releases a minor.

Before the first release a `node-v0.0.0` tag must exist on `main`, otherwise semantic-release starts at 1.0.0.

To install, point the scope at GitHub Packages (`.npmrc`):

```
@leonardopottmayer:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```
