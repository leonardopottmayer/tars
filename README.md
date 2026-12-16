<p align="center">
  <img src="dotnet/docs/assets/logo.png" alt="Tars" width="220">
</p>

# Tars

Tars is an ecosystem of building blocks for backend applications, with one implementation per technology that follows the same ideas: primitives and mediator, data access, messaging, identity, caching, observability and more.

| Folder | What it is | Status |
|---|---|---|
| [`dotnet/`](dotnet/README.md) | `Pottmayer.Tars.*` NuGet packages for .NET | in use |
| [`spec/`](spec/README.md) | Contracts that cross process boundaries (events, errors, tokens, permissions, headers) and conformance vectors every implementation tests against | draft |
| [`node/`](node/README.md) | `@leonardopottmayer/tars-*` npm packages for Node.js and TypeScript | released |

Each implementation is idiomatic in its own language; what travels between processes follows the shared spec, so a .NET service and a Node service can exchange events, accept the same tokens and return the same errors.

Each implementation is versioned and released on its own, with its own tags (`dotnet-v*`, `node-v*`).

What comes next, and which market standards Tars adopts, is in the [roadmap](ROADMAP.md).

## License

Tars is **proprietary, not open source**. See [LICENSE](LICENSE).
