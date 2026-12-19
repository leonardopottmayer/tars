# Coding Conventions

Code-level idioms every Tars package follows. These are not style preferences — they are decisions
already made and applied consistently across the framework, collected here so new code matches the old.

Package-level rules (the four levels, project naming, folder = namespace) live in
[taxonomy.md](./taxonomy.md); this document is about classes and methods **inside** a package.

## `Options` vs `Configuration` suffix

The suffix records **how the type is configured**, so the name tells you whether appsettings is in play.

| Suffix | Means | Test |
|---|---|---|
| `…Options` | Binds to an appsettings section | Has an `IHostApplicationBuilder` + `sectionName` overload that reads a `Tars:…` section |
| `…Configuration` | Configured only in code, via `Action<>` | No section, no binder — a builder you call methods on |

- `MassTransitRabbitMqMessagingOptions`, `MassTransitKafkaMessagingOptions` bind `Tars:Messaging:RabbitMq` /
  `:Kafka` (host, port, credentials differ per environment) → `Options`.
- `MassTransitCompositeConfiguration`, `EventTransportMapConfiguration` are code-only builders — they
  expose methods (`AddRabbitMq<TBus>`, `Route<T>`, closures) that JSON cannot express → `Configuration`.

A trio like `…RabbitMqMessagingOptions` / `…KafkaMessagingOptions` / `…MultiMessagingConfiguration`
breaking symmetry is **correct**: the different suffix signals the last one is not (and cannot be)
appsettings-bound.

## One method per registration

There is **no "register everything" method** in a Runtime or provider-core library. Each registration is
its own small, public, independently callable method; the caller composes exactly what it uses.

**One method per registered item.** A method that registers two services is two methods, even when they are
siblings (`AddTarsIdentityProviderInMemoryClientStore`, `…InMemoryConsentStore`, `…InMemoryArtifactStore`,
never one `…InMemoryStores`). Only a provider entry point that wires a third-party engine
(`AddTarsIdentityProviderOpenIddict`, `AddTarsMassTransitRabbitMq`) may set up several things, and it still
registers none of its dependencies.

> `BrokerMessagingServicesDI` states it in its own doc: *"The pieces every broker provider needs,
> registered one at a time. There is deliberately no 'register everything' method."*

Only a **provider entry point** composes — and even it is *"a composition of the smaller methods, nothing
more; every step is public and callable on its own"* (see `AddTarsMassTransitRabbitMq`). If a method
configures "a whole thing", split it: expose the pieces, let the entry point call them in turn, and let
the docs show how to combine them.

```csharp
// Provider entry point — composes public pieces, nothing hidden:
services.AddTarsIntegrationEventTypeRegistry(eventTypes);
services.AddTarsIntegrationEventRouter();
services.AddTarsIntegrationEventDispatcher();
foreach (var (asm, life) in handlerAssemblies)
    services.AddTarsIntegrationEventHandlers(asm, life);
```

A method registers **only its own piece**, not what that piece depends on: no `TimeProvider.System`, no
`AddOptions<T>()`, no call to another `AddTars*`. Its XML doc names what else must be registered, and the
package's docs have a **Registration** section that lists every call, one per line, with what each needs and
which are optional; the setup example shows those calls:

```csharp
services.AddSingleton(TimeProvider.System);   // the hub and the replay store need a clock
services.AddTarsRealtimeHub();
services.AddTarsMemoryRealtimeReplayStore();
```

A dependency that is missing fails when the container is built (see [Fail fast at startup](#fail-fast-at-startup)):
`ValidateOnBuild` names the type that is missing and the service that needs it.

## `TryAdd` so a consumer can override

Registrations use `TryAdd*` (not `Add*`), so an application that registers its own implementation
**first** wins and the provider leaves it in place. This is how a consumer imposes its own convention
without forking a provider:

```csharp
services.AddTarsIntegrationEventRouter<TenantPrefixedRouter>();   // registered first
services.AddTarsMassTransitRabbitMq(o => …);                       // keeps the router above
```

## `AddTars*` naming, and `AddTarsKeyed*` for keyed

Public registration extensions are named `AddTars<Thing>`. A keyed-DI variant puts **`Keyed` right after
`AddTars`** (infix), not as a suffix: `AddTarsKeyedRabbitMqIntegrationEventBus`, not `…EventBusKeyed`.

This matches the ecosystem and the repo: Microsoft's `AddKeyedScoped`/`AddKeyedSingleton`, and Tars's own
`IKeyedDataContextFactory` / `KeyedAiChatCompletionClientFactory` — "keyed" qualifies the registration, so
it sits before the noun. The keyed bus is the *same* type registered in a keyed slot; the name should not
imply a distinct `…BusKeyed` artifact.

## Fail fast at startup

Validate options and composition **at registration**, not at first use — a misconfiguration should stop
the host from starting, not surface on the first publish in production.

- Options validate themselves (`IsValid()` / `ValidationErrorMessage`) and against their broker's
  capability matrix (`ValidateAgainst(BrokerCapabilities.Amqp, "RabbitMQ")`).
- Composition validates cross-references (`ValidateComposition`: a route to an undeclared transport, or an
  event routed to a transport that has no producer for it).
- Required invariants throw in the constructor (`EventTransportMap` rejects a missing default transport).
- A service that can't be built fails when the container is: an application turns on `ValidateOnBuild` (ASP.NET Core
  already does in `Development`), so a missing `TimeProvider`, store or resolver stops the host instead of the first call.
  Register pieces by type so the container can check them; a factory (`sp => …`) is checked only when it runs, so a
  piece that must be one says what it needs in its XML doc (the inbox decorators need a `TimeProvider`).

```csharp
builder.Host.UseDefaultServiceProvider(o =>
{
    o.ValidateOnBuild = true;   // every registered service can be built
    o.ValidateScopes = true;    // no scoped service captured by a singleton
});
```

The error message names the fix (which method to call, which assembly to register), so the failure is
actionable at the call site.

## Where exceptions live

Who catches the exception decides where it goes:

- **Consumers catch it → `*.Abstractions`, `public`.** It is part of the contract, like the interface that
  throws it: code written against the abstractions must be able to `catch (AiException)` without
  referencing a provider, and swapping the provider must not break that `catch`. Examples: `AiException`,
  `TelegramException`, `SecretProtectionException`, `PasskeyVerificationException`, `TarsGrpcException`.
- **Thrown and caught inside one implementation → that implementation, `internal`.** It never crosses the
  package boundary, so it is not part of any contract (`HttpSignatureException` is caught by
  `HttpMessageVerifier` and turned into a verification result).
- **Expected failures that become an HTTP answer** (a not-found, a conflict) need no new type in the
  framework: the application's exception implements `IExpectedException` from `Pottmayer.Tars.Core.Primitives`.
