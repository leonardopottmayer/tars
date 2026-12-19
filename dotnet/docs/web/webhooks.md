# Web.Http - Webhooks

Webhooks in both directions, as [spec/webhooks.md](../../../spec/webhooks.md) says: sending events to URLs other systems
registered, signed and retried, and receiving webhooks other systems send, verified and deduplicated. The default scheme is
[Standard Webhooks](https://www.standardwebhooks.com) (`v1` HMAC-SHA256, `v2a` Ed25519); [HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421)
(RFC 9421) is the other, chosen per endpoint and per source.

## Packages

| Package | What it has |
|---|---|
| `Pottmayer.Tars.Security.Signatures.Abstractions` | `SignatureKey`, `ISignatureAlgorithm`, `ISignatureKeyResolver` |
| `Pottmayer.Tars.Security.Signatures` | `hmac-sha256`, `ecdsa-p256-sha256`, `rsa-pss-sha512` over .NET, `SignatureAlgorithmCatalog`, in-memory keys |
| `Pottmayer.Tars.Security.Signatures.BouncyCastle` | `ed25519` over BouncyCastle (.NET has no Ed25519 of its own) |
| `Pottmayer.Tars.Web.Http.Signatures(.Abstractions)` | RFC 9421: the signature base, `IHttpMessageSigner`, `IHttpMessageVerifier`, `ContentDigest` (RFC 9530) |
| `Pottmayer.Tars.Web.Http.Webhooks.Abstractions` | the contracts: signers and verifiers, publisher, sender, retry policy, delivery store, duplicate store, errors |
| `Pottmayer.Tars.Web.Http.Webhooks` | Standard Webhooks, the RFC 9421 webhook profile, the sender, the dispatcher and its background service, `WebhooksOptions` |
| `Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore` | the endpoint and message tables, the publisher (in your transaction) and the store (skip-locked claims) |
| `Pottmayer.Tars.Web.Http.Webhooks.AspNetCore` | receiving: the middleware, `[TarsWebhook]`, `RequireTarsWebhook`, `WebhookSourceOptions` |

Each `AddTars*` registers one piece and nothing else, with `TryAdd`: register your own first to replace one (the
payload, the retry policy, the HTTP client, a store, an algorithm, the profile). A piece does not register what it
needs either: `AddTarsWebhooksOptions` for the pieces that read the options, and a `TimeProvider` for the verifiers
(Standard Webhooks and RFC 9421), the sender, the dispatcher and the publisher. The remarks of `WebhooksDI` list the
whole composition.

## Signing and verifying

```csharp
services.AddSingleton(TimeProvider.System);            // the verifiers check timestamps
builder.AddTarsWebhooksOptions();                      // Tars:Web:Http:Webhooks
services.AddTarsSignatureAlgorithmCatalog();
services.AddTarsSignatureHmacSha256();                 // Standard Webhooks v1
services.AddTarsSignatureEd25519BouncyCastle();        // v2a, and RFC 9421 ed25519

services.AddTarsStandardWebhookSigner();
services.AddTarsStandardWebhookVerifier();

// RFC 9421
services.AddTarsHttpMessageSigner();
services.AddTarsHttpMessageVerifier();
services.AddTarsSignatureKeys(trustedKeys);            // or your own ISignatureKeyResolver
services.AddTarsHttpSignatureWebhookProfile();         // spec/webhooks.md's; register your own to change it
services.AddTarsHttpSignatureWebhookSigner();
services.AddTarsHttpSignatureWebhookVerifier();
```

- **Standard Webhooks keys** carry their prefix: `whsec_` (an HMAC secret, `v1`), `whsk_` and `whpk_` (an Ed25519 key
  pair, `v2a`). Several keys sign at once, and a verifier trusts several, for rotation. `v2a` signs the endpoint id, so
  a webhook replayed to another endpoint fails. `WebhookSecrets.NewStandardSecret()` makes a `v1` secret.
- **The verifiers** answer a `Result`: `Tars.Webhooks.InvalidSignature`, or `Tars.Webhooks.TimestampOutOfRange` when
  the timestamp is more than `Tolerance` (5 minutes) away from now, either way.
- **Another algorithm** (the rest of the IANA registry, a post-quantum one): implement `ISignatureAlgorithm` and register
  it before Tars' as `IEnumerable<ISignatureAlgorithm>`; the catalog keeps the first of each name.

## Sending

Endpoints and messages live in your database, next to the changes that publish webhooks, so a webhook is recorded in
the same transaction as its change: never lost, never sent for a change that rolled back.

```csharp
// OnModelCreating
modelBuilder.AddTarsWebhooks("orders");                // the tables of sql/webhooks.postgres.sql

services.AddTarsWebhookEndpointRepository();
services.AddTarsWebhookMessageRepository();
services.AddTarsWebhookPublisher();
services.AddTarsWebhookStore();                        // the database key, when not the default
services.AddTarsWebhookPayloadSerializer();
services.AddTarsWebhookRetryPolicy();
services.AddTarsWebhookHttpClient();                   // returns the IHttpClientBuilder: add a proxy or a handler
services.AddTarsWebhookSender();
services.AddTarsWebhookDispatcher();
services.AddTarsWebhookDispatcherService();            // the background loop; leave it out to dispatch yourself
// + TimeProvider.System, AddTarsWebhooksOptions, an ISecretProtector (Pottmayer.Tars.Security.DataProtection) and the signers above
```

```csharp
// Registering an endpoint: the secret is protected at rest with tars.webhooks.{id}
var endpoint = WebhookEndpoint.Create(url, WebhookScheme.StandardWebhooks, WebhookSecrets.NewStandardSecret(),
    protector, clock, eventTypes: ["orders.order-paid"], owner: tenantId);
await endpoints.AddAsync(endpoint);

// Publishing, inside the unit of work of the change
await publisher.PublishAsync(new WebhookEvent(order.EventId, "orders.order-paid", 1, now, new { orderId = order.Id }), owner: tenantId);
```

- **The request** is `POST` with `{ "type", "version", "timestamp", "data" }` and `webhook-id` (the event id, the same on
  every attempt), each attempt signed anew.
- **Answers**: `2xx` delivered; `410 Gone` fails the message and disables the endpoint; anything else (redirects are not
  followed, 15 seconds without an answer, a connection error) retries on the Standard Webhooks schedule: 5 s, 5 min,
  30 min, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h, plus up to 10% jitter. `429` and `503` with `Retry-After` wait at least
  that long. After the tenth attempt the message fails; `WebhookMessage.Resend()` sends it again with the same id.
- **An endpoint** failing for 5 days with nothing delivered is disabled; `Enable()` brings it back.
- **Dispatchers** claim due messages with the outbox's skip-locked dialects, so several instances can run. Delivery is
  at-least-once: the receiver dedupes by `webhook-id`.

## Receiving

```csharp
services.AddSingleton(TimeProvider.System);
builder.AddTarsWebhooksOptions();
services.AddTarsWebhookDuplicateStore();               // over the ICacheStore: Redis with several instances
builder.AddTarsWebhookSource("stripe");                // Tars:Web:Http:Webhooks:Sources:stripe
services.AddTarsStandardWebhookVerifier();             // and the RFC 9421 verifier if a source uses it

app.UseTarsWebhooks();
app.MapPost("/hooks/stripe", HandleStripe).RequireTarsWebhook("stripe");   // controllers: [TarsWebhook("stripe")]
```

```json
{
  "Tars": {
    "Web": {
      "Http": {
        "Webhooks": {
          "Tolerance": "00:05:00",
          "DuplicateRetention": "4.00:00:00",
          "Sources": {
            "stripe": { "Scheme": "StandardWebhooks", "Keys": [ "whsec_..." ] },
            "partner": { "Scheme": "HttpSignatures" }
          }
        }
      }
    }
  }
}
```

- The middleware reads the raw body (the endpoint still reads it as usual), verifies it with the source's scheme and
  answers `401` with Problem Details when it fails. A source with `whpk_` keys also needs its `EndpointId`.
- **Duplicates**: the `webhook-id` is claimed per source for `DuplicateRetention` (4 days, past the last retry, since a
  retry is signed anew). A repeated id is answered `204` without running the endpoint. When the endpoint throws or
  answers other than `2xx`, the claim is given up, so the sender's retry is processed.
- `UseTarsWebhooks()` fails at startup without an `IWebhookDuplicateStore`; a source that can't be verified fails
  validation at startup.
- RFC 9421 sources trust the keys of the `ISignatureKeyResolver`, shared by every RFC 9421 source, unless the source
  has keys of its own: `services.AddTarsWebhookSourceKeys("partner", key1, key2)` (or a keyed `ISignatureKeyResolver`
  under the source's name). Then that source trusts only those, and a key of another source doesn't open it.

## Options (`Tars:Web:Http:Webhooks`)

| Option | Default | |
|---|---|---|
| `Tolerance` | 5 min | how far a timestamp may be from now, both ways |
| `DuplicateRetention` | 4 days | how long a received id is remembered; at least `Tolerance` |
| `Schedule` | Standard Webhooks' | the delay before each attempt; its length is the number of attempts |
| `MaxJitter` | 0.1 | the most of a delay added at random |
| `Timeout` | 15 s | per attempt |
| `DisableEndpointAfter` | 5 days | failing with nothing delivered |
| `PollingInterval`, `BatchSize`, `LeaseDuration` | 5 s, 50, 5 min | the dispatcher; keep the lease above the timeout |
| `PurgeEnabled`, `RetentionPeriod` | true, 7 days | delivered messages older than this are deleted; failed ones stay |
| `PurgeInterval`, `PurgeBatchSize` | 1 h, 500 | how often the dispatcher service purges, and how many rows per statement |

## Example

[`dotnet/examples/Pottmayer.Tars.Examples.Webhooks`](../../examples/Pottmayer.Tars.Examples.Webhooks) is a minimal API
that sends to itself over SQLite, both schemes; its tests run it over HTTP. Node's `node/examples/webhooks` has the
same API, and its interop test sends from each to the other.
