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

Families after phase 0, in order: observability, HTTP, user context, messaging, data, security, multitenancy,
feature flags, communication, AI ([roadmap](../ROADMAP.md)).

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
