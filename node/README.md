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
| `tars-caching` | a cache contract with memory and Redis providers, an atomic `setIfAbsent` and `increment`, and `redisCheck` for tars-health |
| `tars-http` | errors as Problem Details (RFC 9457), validation with any Standard Schema library, the JSON conventions, pagination headers, the optional envelope and the error responses in an OpenAPI document; adapters for Express, Fastify, NestJS and Next.js |
| `tars-user-context` | the current user from a verified access token (RFC 9068, keys from OpenID Connect Discovery), on AsyncLocalStorage; adapters for Node HTTP (Express, NestJS), Fastify and Next.js |
| `tars-messaging` | integration events (names, versions, routing keys from the spec), the Tars envelope and CloudEvents formats, retries and dead letters, and an in-process transport |
| `tars-messaging-rabbitmq` | the RabbitMQ transport (rabbitmq-client), with the topology of the .NET packages, and `rabbitMqCheck` |
| `tars-messaging-kafka` | the Kafka transport (Confluent's client, librdkafka), broadcast events only, and `kafkaCheck` |
| `tars-data` | the unit of work on AsyncLocalStorage for any database or ORM, the transactional outbox and its relay, and the inbox, as ports |
| `tars-data-sql` | the outbox and inbox in SQL tables shared with .NET; dialects for PostgreSQL, MySQL, SQL Server, SQLite and Oracle; connectors for pg, Postgres.js, mysql2, mssql, oracledb, node:sqlite, better-sqlite3, Prisma, Drizzle, Kysely, TypeORM, Knex (and Objection), MikroORM and Sequelize; `sqlCheck` |
| `tars-data-mongodb` | the unit of work on MongoDB sessions and the outbox and inbox in collections; Mongoose models join it; `mongoCheck` |
| `tars-authorization` | permissions per action declared in code, roles with allow and deny (spec/permissions.md), a cached check, a feature flag per permission, API keys bounded by what they list; adapters for Express, Fastify, NestJS and Next.js |
| `tars-identity` | access tokens as spec/tokens.md says (ES256, JWKS, OpenID Connect Discovery), refresh tokens with rotation and reuse detection, revocation, magic links, and the sign-in endpoints of .NET with header, cookie or body delivery |
| `tars-identity-provider` | the rules of the identity provider (spec/identity-provider.md) that implementations share: PKCE, redirect URI matching, client ID metadata document URLs, device user codes, DPoP proofs, client certificate thumbprints, discovery paths |
| `tars-identity-provider-oidc-provider` | an OAuth 2.1 / OpenID Connect provider over panva's oidc-provider: authorization code with PKCE, refresh rotation, client credentials, device flow, token exchange, PAR, DPoP, mTLS, dynamic registration and client ID metadata documents, login and consent through your own pages; a memory and a SQL store |
| `tars-scim` | a SCIM 2.0 service provider (spec/scim.md): users and groups, filters, PATCH, discovery, over a store you write |
| `tars-saml` | a SAML 2.0 identity provider (spec/saml.md) over samlify: SP- and IdP-initiated sign-in, signed assertions, login through the OpenID Connect provider |
| `tars-data-protection` | secrets encrypted at rest with AES-256-GCM, bound to a context, with versioned keys: the format of .NET (spec/protected-data.md) |
| `tars-passkeys` | WebAuthn sign-in (spec/passkeys.md): single-use ceremonies, unique credentials, owner and counter checks, over a swappable engine |
| `tars-passkeys-simplewebauthn` | the passkeys engine over SimpleWebAuthn |
| `tars-totp` | authenticator-app second factor (spec/totp.md): enrollment, no replay, recovery codes, the secret as protected data, over a swappable engine |
| `tars-totp-otpauth` | the TOTP engine over otpauth |
| `tars-multitenancy` | the current tenant on AsyncLocalStorage, resolved from the token, `X-Tenant-Key`, the subdomain or your own source, refused when sources disagree (spec/headers.md); one instance per tenant and work per tenant; adapters for Express, Fastify, NestJS and Next.js |
| `tars-health` | health checks: `/health/live` and `/health/ready` in health+json, checks in parallel with a timeout, a replaceable body; adapters for Express, Fastify, NestJS and Next.js |
| `tars-rate-limit` | rate limits (IETF RateLimit fields): named policies per caller over tars-caching, `429` with `Retry-After`; adapters for Express, Fastify, NestJS and Next.js |
| `tars-idempotency` | Idempotency-Key (IETF draft): a retried `POST` or `PATCH` gets the first answer again instead of running twice; adapters for Express, Fastify, NestJS and Next.js |
| `tars-signatures` | the signature algorithms of spec/webhooks.md over node:crypto (`hmac-sha256`, `ecdsa-p256-sha256`, `rsa-pss-sha512`, `ed25519`), a catalog you add your own to, trusted keys by id |
| `tars-http-signatures` | HTTP Message Signatures (RFC 9421): the signature base, Content-Digest (RFC 9530), a signer and a verifier |
| `tars-webhooks` | webhooks (spec/webhooks.md): Standard Webhooks `v1`/`v2a` and RFC 9421 signatures, delivery on the Standard Webhooks schedule, receiving with duplicate detection; adapters for Express, Fastify, NestJS and Next.js |
| `tars-webhooks-sql` | the webhook endpoints and messages in SQL tables shared with .NET, written in the publisher's transaction and claimed with skip-locked dialects |
| `tars-realtime` | server push (spec/realtime.md) over Server-Sent Events and WebSocket: targets and groups, replay on reconnect, an in-memory or Redis backplane shared with .NET; `node:http`, Express, Fastify, NestJS and Next.js (event streams) |
| `tars-grpc` | gRPC (spec/grpc.md): Tars errors as statuses with `google.rpc` details and back; services and a client interceptor for `@grpc/grpc-js` with the correlation id, user, tenant and permissions |
| `tars-feature-flags` | global switches declared in code with a default and a parent, overrides from your store cached in tars-caching, read through OpenFeature with the Tars provider, a 404 `Tars.FeatureDisabled`; plugs into tars-authorization; adapters for Express, Fastify, NestJS and Next.js |
| `tars-email` | one `EmailSender` contract and a logging sender for development and tests |
| `tars-email-smtp` | e-mail over SMTP with nodemailer |
| `tars-telegram` | a stateless Telegram Bot API client over fetch: send, voice, inline keyboards, long polling, files, webhooks; several bots by name; failures that say whether a retry can help |
| `tars-ai` | chat with tool calling and text to speech behind provider-neutral contracts, an `AiError` that says whether a retry can help, providers by name |
| `tars-ai-gemini` | Gemini chat (tools, attachments, reasoning, streaming) and speech (WAV, streamed PCM) over fetch, retrying transient failures |
| `tars-ai-mcp` | tars-authorization on the tools of an MCP server built with the official SDK, and Tars errors as tool errors |
| `tars-observability` | OpenTelemetry traces, metrics and logs over OTLP, with the correlation id on the request span and on every log line |

Families after phase 0, in order: observability (done), HTTP (done), user context (done), messaging (done), data (done), security (done), multitenancy (done),
feature flags (done), communication (done), AI (done) ([roadmap](../ROADMAP.md)).

## Observability

`tars-observability` starts the official OpenTelemetry SDK and ties it to `tars-context`: a request without
`traceparent` takes its trace id from the trace started here, its correlation id goes on the HTTP server span as
`tars.correlation_id` (the name the .NET packages use), and `correlationFields` adds it to every log line.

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

Outgoing `fetch` spans mask a Telegram bot token in `url.full` (`/bot***/`): `register` does it, and an app that builds
`UndiciInstrumentation` itself passes `{ requestHook: maskBotTokens }`.

Logs: pino is the default (Fastify's own logger, and usable in NestJS). `pino({ mixin: correlationFields })` adds the
correlation id; the `pino` instrumentation adds `trace_id` and `span_id` and sends the logs over OTLP.

The example apps' observability tests run each app in its own Node with the register and a fake OTLP collector (Vitest's
module loader bypasses the instrumentation hooks), and check that the server span and the log line share the
correlation id and the trace id.

## HTTP

Errors are thrown, not returned: `throw notFound('Orders.NotFound', 'Order not found.')` (from `tars-core`; also
`conflict`, `businessError`, `unauthorized`, `forbidden`, `validationError`, or `new TarsError(type, { code, detail, errors })`).
The type decides the status (spec/http-responses.md). Anything else thrown is a 500 `Tars.InternalServerError` that
reveals nothing; an error a library raises with a 4xx `status` (a malformed body) gets the code of that status.

| Framework | Errors | Envelope (optional) | JSON conventions |
|---|---|---|---|
| Express (`/express`) | `app.use(tarsNotFound())` then `app.use(tarsErrors())`, after the routes | `tarsEnvelope()` on the app or a router | `useTarsJson(app)` |
| Fastify (`/fastify`) | `await app.register(tarsHttp)`; schema validation errors keep a pointer per field | `register(tarsEnvelope)` in the scope to wrap | included in `tarsHttp` |
| NestJS (`/nest`) | `app.useGlobalFilters(new TarsExceptionFilter())` | `new TarsEnvelopeInterceptor()`, global or `@UseInterceptors` | `useTarsJson(app)` |
| Next.js (`/fetch`) | `withTarsHttp(handler)` per route handler, inside `withTarsContext` | `withTarsHttp(handler, { envelope: true })` | answer with `json(body)` |
| none | `problemForError(error, path)` gives the body | `envelope(data)` | `stringify(value)` |

- **Validation**: `await parse(schema, body)` takes any Standard Schema validator (Zod 4, Valibot, ArkType) and throws a
  400 whose `errors` point at each field: `#/items/0/sku`.
- **JSON**: a `bigint` is written as a string; decimals stay strings (`DecimalString`, validate with `DECIMAL_PATTERN`);
  dates already serialize as RFC 3339 UTC.
- **Envelope**: `{ success: true, data, traceId? }`, as in .NET; a 204 becomes a 200 with `data: null`; errors are never
  wrapped.
- **Options**: `includeTraceId` puts the request's trace id in error bodies and envelopes (off by default, as in .NET);
  `details` replaces the default English `detail` per error type.
- **Pagination**: `paginationHeaders({ page, pageSize, totalCount })` gives the four `X-Pagination-*` headers.
- **OpenAPI** (`/openapi`): `withTarsErrors(document)` takes the document of any generator and adds the `HttpProblem`
  schema and, on every operation, a `application/problem+json` response for 400, 401, 403, 404, 409, 422 and 500 (the
  ones an operation declares are kept; `statuses` picks others). `DECIMAL_SCHEMA`, `INT64_SCHEMA` and
  `envelopeSchema(data)` describe the JSON conventions and the envelope in your own schemas.
  Fastify: `transformObject: (d) => withTarsErrors('openapiObject' in d ? d.openapiObject : d.swaggerObject)` in
  `@fastify/swagger`; NestJS: `withTarsErrors(SwaggerModule.createDocument(app, config))`.
- Next.js answers a route that doesn't exist with its own HTML page, not Problem Details.

## Idempotency

```ts
const engine = idempotency({ cache }) // Redis when several instances serve the API

// Express (and NestJS: consumer.apply(idempotent(engine)).forRoutes(...), with NestFactory.create(..., { rawBody: true }))
app.use(express.json({ verify: keepRawBody }))
app.post('/orders', idempotent(engine), createOrder)
// Fastify
app.post('/orders', { ...idempotencyHooks(engine) }, createOrder)
// Next.js
export const POST = withTarsHttp(withIdempotency(createOrder, engine))
```

- **Answers** (spec/headers.md): no key where required, `400 Tars.IdempotencyKeyMissing`; an empty key or one over 255
  characters, `400 Tars.IdempotencyKeyInvalid`; the first request runs and a `2xx` or `4xx` answer is kept for 24 hours
  (`retentionMs`), a `5xx`, `429` or failure releases the key; a retry while it runs, `409 Tars.IdempotencyInProgress`;
  after, the kept answer with `Idempotent-Replayed: true`; the same key on another endpoint or body,
  `422 Tars.IdempotencyKeyReused`. `{ required: false }` honours the key without demanding it.
- **Scope**: keys belong to the tenant (tars-multitenancy) and the user (tars-user-context): mount after both.
- **Raw body**: the fingerprint is over the body bytes, so Express keeps them with `keepRawBody` and NestJS with
  `rawBody: true`; without them the middleware fails instead of guessing. Fastify's hooks keep them themselves.
- **Claims** use the cache's atomic `setIfAbsent` and expire after 1 minute (`claimTimeoutMs`), so a process that dies
  mid-request does not hold a key. The kept record is the JSON .NET writes: both can share one Redis.

## Webhooks

```ts
const algorithms = signatureAlgorithmCatalog() // the four of the spec; put your own first to add or replace one

// Sending: endpoints and messages in your database, recorded in the transaction of the change
const { repository, publisher, deliveryStore } = sqlWebhooks(database) // sql/webhooks.{postgres,sqlite}.sql
const id = randomUUID()
await repository.addEndpoint({ id, url, scheme: 'standard-webhooks', eventTypes: ['orders.order-paid'], owner: tenantId,
  protectedSecret: protector.protect(newStandardSecret(), protectionContext(id)), createdAt: new Date() })
await database.unitOfWork.run(async () => {
  await saveOrder(order)
  await publisher.publish({ id: order.eventId, type: 'orders.order-paid', version: 1, occurredAt: new Date(), data: { orderId: order.id } }, tenantId)
})
const dispatcher = webhookDispatcher({
  store: deliveryStore,
  sender: httpWebhookSender({ protector, standardSigner: standardWebhookSigner(algorithms) }),
})
dispatcher.start() // any number of instances; stop() on shutdown

// Receiving
const receiver = webhookReceiver({
  sources: { acme: { keys: [process.env.ACME_WEBHOOK_SECRET!] } },
  duplicates: cacheDuplicateStore(cache), // Redis when several instances receive
  standardVerifier: standardWebhookVerifier({ algorithms }),
})
// Express (and NestJS, with NestFactory.create(..., { rawBody: true }))
app.use(express.json({ verify: keepRawBody }))
app.post('/hooks/acme', webhook(receiver, 'acme'), handleAcme)
// Fastify
app.post('/hooks/acme', { ...webhookHooks(receiver, 'acme') }, handleAcme)
// Next.js
export const POST = withTarsHttp(withWebhook(handleAcme, receiver, 'acme'))
```

- **Signatures**: Standard Webhooks keys carry their prefix (`whsec_` for `v1`, `whsk_`/`whpk_` for `v2a`, which also
  signs the endpoint id); several keys sign or are trusted at once, for rotation. RFC 9421 endpoints use the webhook
  profile (`httpSignatureWebhookSigner`/`Verifier`), whose keys come from a `SignatureKeyResolver`. A failed check throws
  `401 Tars.Webhooks.InvalidSignature`, or `Tars.Webhooks.TimestampOutOfRange` past the 5-minute tolerance.
- **Delivery**: `2xx` delivered; `410` fails and disables the endpoint; anything else, no redirects followed and 15 s
  without an answer included, retries on the Standard Webhooks schedule (5 s to 24 h, ten attempts, up to 10% jitter),
  no earlier than `Retry-After` on `429` and `503`. An endpoint failing for 5 days with nothing delivered is disabled.
  `repository.resend(messageId)` sends a message again with the same `webhook-id`. Delivery is at-least-once.
  The dispatcher deletes delivered messages older than 7 days (its `retentionMs`; `0` keeps them), every hour
  (`purgeIntervalMs`), `purgeBatchSize` (500) rows at a time; `purgeOnce()` does it now. Failed messages stay.
- **Receiving**: each source names its scheme and keys, checked when the receiver is created. A repeated `webhook-id`
  is answered `204` without running the route; when the route throws or answers other than `2xx`, the id is released
  for the sender's retry. Ids are kept 4 days (`retentionMs`), past the last retry, since a retry is signed anew.
  An RFC 9421 source with `httpSignatureKeys` trusts only those, instead of the verifier's shared resolver.
- **Shared with .NET**: the tables, the payload and every signature (spec/conformance/webhooks.json), so either side
  can send to or receive from the other. `examples/webhooks` proves it: with `TARS_DOTNET_WEBHOOKS_EXAMPLE` set to the
  built `dotnet/examples/Pottmayer.Tars.Examples.Webhooks` dll, its interop test has each send to the other.

## Realtime

```ts
const hub = realtimeHub({
  backplane: redisBackplane({ publisher: redis, subscriber: redis.duplicate() }), // default: in memory, one instance
  handlers: { 'chat.send-message': async (request, connection) => ({ messageId: await send(request.data) }) },
})
const realtime = { hub, authenticate: bearer({ issuer, audience }), tenants, onConnect: (connection) => connection.join('lobby') }

const events = serverSentEvents(realtime)                          // tars-realtime/node
// Express, NestJS (a controller with @Req() and @Res()), node:http
app.get('/events', events)
attachWebSocket(server, '/ws', realtime)                           // the server listen() returns; app.getHttpServer() in NestJS
// Fastify
app.get('/events', (req, reply) => (reply.hijack(), events(req.raw, reply.raw)))
attachWebSocket(app.server, '/ws', realtime)
// Next.js (event streams only: a route handler can't hold a WebSocket)
export const GET = serverSentEvents(realtime)                      // tars-realtime/fetch

await hub.publish({ tenant: 'acme', user: '42' }, 'orders.order-paid', { orderId: '42' })
```

- **Connections**: the user and the tenant are resolved when the connection opens, as for a request; without a user it
  is refused with `401` (`allowAnonymous` lets it in). A browser can't send headers: use the token cookie of `bearer`,
  or `queryToken: true` for `?access_token=`. The token's `exp` ends the connection (`4401`, or the end of the stream).
- **Event streams** reconnect with `Last-Event-ID`: the instance sends what the connection missed from the last 1000
  messages (5 minutes), else `tars.reset`. A `: ping` goes out after 15 s without a frame.
- **WebSocket** (`tars.v1`): a client request `{ type, id?, data? }` runs its handler with the connection's user, tenant
  and correlation id, and is answered `tars.ack` or `tars.error` (Problem Details). Binary frames close with `1003`,
  messages over 64 KiB with `1009`, a client too far behind with `1013`.
- **Several instances**: the Redis backplane (`tars:realtime`) carries the same JSON as .NET's, so Node and .NET
  instances serve the same clients.

## gRPC

```ts
server.addService(definition, tarsService(definition, {
  GetOrder: async (request) => (await orders.find(request.id)) ?? throwNotFound(), // a TarsError becomes its status
  WatchOrders: async function* (request) { yield* orders.watch(request.tenant) },
}, { authenticate: bearer({ issuer, audience }), tenants, authorization: authz, permissions: { GetOrder: 'orders.read' } }))

const client = new Orders(address, credentials, { interceptors: [tarsClientInterceptor] }) // sends the correlation id and tenant
client.GetOrder({ id }, (error, order) => { if (error) throw tarsErrorOf(error) })      // the Tars error back
```

Failures carry `grpc-status-details-bin` with the Tars code (`ErrorInfo`) and field errors (`BadRequest`), byte for byte
as .NET writes them, so either side reads the other's. A method that requires permissions fails with `UNAUTHENTICATED`
without a user and `PERMISSION_DENIED` without the permission. `toGrpcStatus` and `fromGrpcStatus` (the package root)
work with any gRPC library. `examples/grpc` serves the same Orders service as `dotnet/examples/Pottmayer.Tars.Examples.Grpc`;
with `TARS_DOTNET_GRPC_EXAMPLE` set to that example's built dll, its interop test has each call the other.

## Health checks

```ts
const probes = health({ checks: { database: sqlCheck(db), redis: redisCheck(client), rabbitmq: rabbitMqCheck(transport) } })

app.use(healthRouter(probes))   // Express, and NestJS: nest.use(healthRouter(probes))
healthRoutes(app, probes)       // Fastify
export const GET = healthHandler(probes, 'ready') // Next.js: app/health/ready/route.ts (and 'live')
```

- **Answers** (spec/health.md): `/health/live` runs no check and answers 200; `/health/ready` runs every check in
  parallel and answers 200 for `pass` and `warn`, 503 for `fail`, in `application/health+json` with each check's status
  and duration.
- **Checks** are functions resolving to `pass`, `warn` or `fail` (nothing is `pass`); a throw or a run past `timeoutMs`
  (5 s) fails, and the error goes to `onError` (`console.error`), never to the body.
- **Another body**: `format: (results, status) => ({ contentType, body })`; the status codes stay.

## Rate limits

```ts
const limits = rateLimits({ cache, policies: { login: { quota: 5, window: 60 } } }) // Redis when several instances serve the API

// Express (and NestJS: consumer.apply(rateLimited(limits, 'login')).forRoutes(...))
app.post('/sign-in', rateLimited(limits, 'login'), signIn)
// Fastify
app.post('/sign-in', { onRequest: rateLimitHook(limits, 'login') }, signIn)
// Next.js: a Request has no client address, so give it one
export const POST = withTarsHttp(withRateLimit(signIn, limits, 'login', { address: (r) => r.headers.get('x-forwarded-for')?.split(',')[0] }))
```

- **Answers** (spec/headers.md): every answer of a limited route carries `RateLimit-Policy: "login";q=5;w=60` and
  `RateLimit: "login";a=2;w=17` (what is left, seconds to the next window); past the quota, `429 Tars.RateLimited` with
  `Retry-After`, answered by tars-http.
- **Counting**: a fixed window aligned on the clock and the cache's atomic `increment`, per tenant (tars-multitenancy)
  and user (tars-user-context), or the address when anonymous: mount after both, and behind a proxy set Express's
  `trust proxy` or Fastify's `trustProxy`. `{ partition: (req) => ... }` counts another way. The counter keys are the
  ones .NET uses.
- **Fail open**: when the cache can't be reached the request goes through without the fields, and `onError` hears of it.

## User context

```ts
const authenticate = bearer({ issuer: 'https://auth.example.com', audience: 'orders-api' })
app.use(tarsUser(authenticate)) // Express; Fastify: app.register(tarsUser, { authenticate }); Next: withTarsUser(handler, authenticate)

const user = requireUser() // or currentUser(), undefined when anonymous
user.id; user.clientId; user.tenantKey; user.scopes; user.claims
```

- `bearer` verifies as spec/tokens.md says: keys found through `{issuer}/.well-known/openid-configuration` and the
  JWKS (cached; an unknown `kid` refetches it, at most every 30 s), `typ: at+jwt`, `iss`, `aud`, `nbf`, `exp` with 60 s
  of skew, and `sub`, `client_id`, `jti`, `iat`, `exp` required. `ES256` by default; `algorithms` changes the list;
  `none` is always refused. `secret` switches to HS256 without discovery, for a single service that issues its own
  tokens.
- No token: the request is anonymous, and `requireUser()` answers a 401 `Tars.Unauthorized`. A refused token: a 401
  with `WWW-Authenticate: Bearer error="invalid_token"`. An issuer that can't be reached: a 500.
- Another library verified the token (`@fastify/jwt`, Passport)? Write an `Authenticator` that returns
  `userFromClaims(claims)`.
- Issuing tokens (login, key rotation) is the security family.

## Messaging

```ts
const OrderPlaced = defineEvent({ name: 'orders.order-placed', schema: z.object({ orderId: z.string() }) })
const Interaction = defineEvent<{ text: string }>({ name: 'inbound.interaction', version: 2, keyed: true })

const bus = createBus({ transport: rabbitMqTransport({ connection: 'amqp://localhost', queue: 'agenda-worker' }), source: 'shop/orders' })
bus.subscribe(OrderPlaced, async (data, event) => { /* runs with the event's correlation id */ })
bus.subscribe(Interaction, handler, { pattern: 'agenda.#' }) // keyed: relative to the name
await bus.start()

await bus.publish(OrderPlaced, { orderId: 'o-1' })
await bus.publish(Interaction, { text: 'done' }, { key: 'agenda.task_done' })
```

- **Formats**: the Tars envelope by default (`format` on the bus, or per event); consumers read every format in
  `formats` (Tars and CloudEvents) by `content-type`, so a producer can switch without a coordinated deploy.
- **Failures**: a handler that throws (or a payload its `schema` refuses) is retried `retries` times (3) with
  backoff from `retryDelayMs` (200 ms, doubled), then dead-lettered: `{queue}.dlq` on RabbitMQ, `{group}.dlq` on
  Kafka (with the original topic in `tars-dead-letter-topic`).
- **RabbitMQ**: an exchange per event name (`fanout` broadcast, `topic` keyed), one durable queue per service,
  publisher confirms, reconnection. The same topology as the .NET packages.
- **Kafka**: a topic per event name, a consumer group per service, offsets from the beginning for a new group.
  Keyed events are refused at startup and at publish (spec/events.md). The client is native: pnpm needs
  `allowBuilds: '@confluentinc/kafka-javascript': true`.
- `memoryTransport()` delivers inside the process: tests, and modules of one process.
- **AsyncAPI**: `asyncApi({ info, publishes: [OrderPlaced], consumes: [Interaction] })` gives the AsyncAPI 3.0 document
  of the service's events: a channel per event (`{suffix}` for keyed ones), the message as its format writes it, the
  payload's JSON Schema when the schema library exposes one (Standard JSON Schema: Zod 4.2+, ArkType), and a `send`
  or `receive` operation each.
- The outbox and the inbox are in the data family (below). Not yet: the MassTransit envelope (only to talk to MassTransit services), and OpenTelemetry spans for the brokers (OpenTelemetry's own
  instrumentations cover amqplib and kafkajs, not these two clients; community ones exist for the Kafka client).

## Data

The domain and the use cases depend on ports; databases and ORMs are adapters. Tars gives the unit of work, the
outbox and the inbox; repositories stay the application's own ports, written with its ORM.

```ts
// adapters: one connector per database (subpath of tars-data-sql, or tars-data-mongodb)
const database = prismaDatabase(prisma, postgres) // or pgDatabase(pool), knexDatabase(knex, mysql), mongoDatabase(client, db)...
const bus = createBus({
  transport: outboxTransport({ transport: rabbitMqTransport({ connection, queue: 'orders' }), outbox: sqlOutbox(database), unitOfWork: database.unitOfWork }),
  source: 'shop/orders',
})
outboxRelay({ outbox: sqlOutbox(database), transport: rabbitMqTransport({ connection, queue: 'orders' }) }).start()

// a repository (adapter) writes in the open transaction
class PrismaOrders implements Orders {
  save(order: Order) { return database.unitOfWork.transaction()!.order.create({ data: order }) }
}

// the use case sees only ports: UnitOfWork, Orders, EventBus
await unitOfWork.run(async () => {
  await orders.save(order)
  await bus.publish(OrderPlaced, { orderId: order.id }) // committed with the order, or not at all
})

// a consumer handles each event once
const once = withInbox({ unitOfWork: database.unitOfWork, inbox: sqlInbox(database), consumer: 'billing.charge-order' })
bus.subscribe(OrderPlaced, once(async (data) => { /* its writes commit with the inbox record */ }))
```

- **Unit of work**: `run` opens a transaction the way the database does and keeps it on AsyncLocalStorage; a `run`
  inside a `run` joins it. Any database is one function away: `unitOfWork((work) => db.transaction(work))`.
- **Tables**: `tars_outbox_message` and `tars_inbox_message`, with the table and column names of Tars for .NET; on
  PostgreSQL the script is the same as .NET's, so a Node and a .NET service can share the table. The scripts are in
  `tars-data-sql/sql/{outbox,inbox}.{postgres,mysql,sqlserver,sqlite,oracle}.sql`: run them as migrations (migris or
  any other tool). On MongoDB, the collections take the same names; `createOutboxIndexes` creates the indexes.
- **Relay**: every `pollingIntervalMs` (5 s) it claims `batchSize` (100) due messages, hidden from other relays for
  `leaseMs` (5 min), so any number of instances can run. A failed delivery waits 2^n s (at most 5 min); after
  `maxAttempts` (8) it is dead. Dispatched messages are purged after `retentionMs` (7 days). The same defaults as .NET.
- **Claiming**: `FOR UPDATE SKIP LOCKED` on PostgreSQL, MySQL and Oracle; on SQL Server one `UPDATE` over a CTE with
  `UPDLOCK, READPAST` (a locking SELECT then an UPDATE deadlocks between relays there); SQLite has one writer, so
  its connectors start every transaction with `BEGIN IMMEDIATE`. Another database is a `SqlDialect` more;
  another driver or ORM is a `SqlDatabase` more (`dialect`, `unitOfWork`, `executor`).
- **Inbox**: the handler and the record commit together; a redelivery finds the record and is skipped. Tars never
  deletes inbox rows: purge them past the longest redelivery you expect (a TTL index on MongoDB).
- **ORMs**: an ORM can sit on any database, so its connector takes the dialect. Prisma ends interactive
  transactions after 5 s (`prismaDatabase(prisma, dialect, { timeout })`); Drizzle on better-sqlite3 can't run async
  transactions (use `betterSqlite3Database`); SQLite through an ORM starts transactions as the ORM does, not
  `BEGIN IMMEDIATE`. MongoDB needs a replica set for transactions, and the driver retries a unit of work on
  transient errors.
- Not yet: a generic repository port (repositories are the application's own), and Cassandra or other databases
  without transactions.

## Security

```ts
// the service that signs users in
const issuer = await tokenIssuer({ issuer: 'https://auth.example.com', audience: 'orders-api', keys: [{ kid: '2026-12', privateKeyPem }] })
const identity = identityEndpoints({
  issuer,
  refresh: refreshTokens({ store: myRefreshTokenStore }),
  password: async ({ username, password }) => {
    const user = await users.check(username, password) // your own hashing (argon2id, scrypt...)
    return user && { subject: user.id }
  },
  revocation: { store: myRevocationStore },
})
app.use(tarsUser(revocationCheck(bearer({ issuer: issuer.discovery().issuer, audience: 'orders-api' }), myRevocationStore)))
app.use(identityMiddleware(identity)) // Fastify: app.register(tarsIdentity, { identity }); Next.js: identity.handle(request)

// every service: who may do what
const catalog = permissionCatalog((p) => p.module('finances').resource('cards').crud().resource('imports').actions('run'))
const authz = authorization({ catalog, store: { grants: (userId) => myGrants(userId) }, cache: redisCache(redis) })
app.delete('/cards/:id', requirePermission(authz, 'finances.cards.delete'), handler) // or await authz.authorize('...') anywhere

// secrets at rest
const protector = secretProtector({ keys: { '2026-12': keyBase64 }, activeKeyVersion: '2026-12' })
const stored = protector.protect(oauthRefreshToken, `integrations.credentials.${id}`)

// passkeys
const passkeys = passkeyService({
  engine: simpleWebAuthnPasskeyEngine(passkeyOptions), // { rpId: 'example.com', rpName: 'Example', origins: ['https://example.com'] }
  credentials: myPasskeyStore,                         // your table
  ceremonies: memoryPasskeyCeremonyStore(),            // one instance; several need a shared store
  options: passkeyOptions,
})
const { ceremonyId, optionsJson } = await passkeys.beginSignIn()        // send optionsJson to the browser
const { userHandle } = await passkeys.finishSignIn(ceremonyId, responseJson) // credential.toJSON() from the browser

// TOTP (authenticator app)
const totp = totpService({ engine: otpauthTotpEngine(), credentials: myTotpStore, protector, options: { issuer: 'Pandora' } })
const { secret, uri } = await totp.beginEnrollment(userId, 'ana@example.com') // uri → QR code
const recoveryCodes = await totp.confirmEnrollment(userId, codeFromTheApp)    // show once
await totp.verify(userId, code) // after the password: { method: 'totp' | 'recovery-code' }, or Tars.Totp.InvalidCode
```

- **Tokens**: `tokenIssuer` signs ES256 with one key and keeps older public keys in the JWKS while their tokens
  expire; `HS256` with a `secret` is for a single service, without discovery. Keys are checked when it is built.
- **Endpoints**: the same paths and bodies as .NET (`/identity/sign-in/password`, `/sign-in/api-key`,
  `/sign-in/magic-link/request` and `/consume`, `/refresh`, `/sign-out`), each only when its flow is configured, plus
  discovery and the JWKS. Delivery `header` (default), `cookie` (HttpOnly `tars.at` and `tars.rt`; read them back with
  `bearer({ cookie: 'tars.at' })`), `body`, or `hybrid` (`X-Client-Type: web` or `api`). Rate-limit the paths with
  tars-rate-limit.
- **Stores**: refresh tokens, revocations and magic links are ports with in-memory implementations; keep them in your
  database. They hold only SHA-256 hashes, in the same format as .NET.
- **Permissions**: `module.resource.action`, declared in code and checked when the catalog is built. Grants come from
  your store (roles ∪ allows − denies, deny wins) and are cached for 5 minutes per user; call `invalidate(userId)`
  after a user's grants change and `invalidateAll()` after a role does. With a shared cache (Redis) it reaches every
  instance. A permission with a feature needs `features`: `(key) => client.getBooleanValue(key, false)` over OpenFeature.
- **API keys**: a user whose claims carry `api_key_id` and `api_key_access: 'listed'` does only what the owner holds
  and `api_key_permission` lists.
- **Protected data**: `{version}.{base64(nonce ‖ ciphertext ‖ tag)}`, the context as authenticated data: a value
  stored by a .NET service opens in Node. Keep old keys until nothing they encrypted is left.
- **Passkeys**: discoverable credentials, user verification required, no attestation; options and responses are the
  WebAuthn Level 3 JSON (`PublicKeyCredential.parse…OptionsFromJSON`, `credential.toJSON()`). The engine checks origin,
  RP ID, challenge and signature; the service checks the rest, so another library only writes the four engine methods.
  `finishSignIn` says who signed in; issuing tokens is yours. Failures are `Tars.Passkey.*` errors, the same as .NET.
- **TOTP**: SHA-1, 6 digits, 30 s, one step of drift each way; a code whose step isn't after the last accepted one is
  refused (no replay). The engine only computes codes; the service does the rest. Your store must make
  `tryRecordStep` and `tryConsumeRecoveryCode` atomic (a conditional `UPDATE`). Recovery codes are `XXXXX-XXXXX`,
  stored as SHA-256; the secret is protected data with the context `tars.totp.{userId}`, the same as .NET.
- Not yet: signing in with Google or Microsoft (OAuth client) ([roadmap](../ROADMAP.md)).

### Identity provider (OAuth 2.1 / OpenID Connect, SAML, SCIM)

```ts
// the provider: no screens of its own, it sends the browser to yours
const { provider, handler, revokeConsent, prune } = await identityProvider({
  issuer: 'https://id.example.com',                   // no path
  signingKey: { kid: '2026-12', privateKeyPem },        // ES256
  publishedKeys: [{ kid: '2026-06', publicKeyPem }],    // rotation: the next key, or the last one until its tokens expire
  cookieKeys: [cookieSecret],
  loginUrl: 'https://app.example.com/login',            // ?interaction=<id>
  consentUrl: 'https://app.example.com/consent',
  deviceUrl: 'https://app.example.com/device',
  authenticate: bearer({ issuer: 'https://id.example.com', audience: 'tars' }), // who is signed in, on the interaction endpoints
  findAccount: async (sub) => users.claims(sub),        // the claims of a user, or undefined
  clients: [{ client_id: 'web', redirect_uris: ['https://app.example.com/cb'], token_endpoint_auth_method: 'none', first_party: true }],
  adapter: sqlAdapter(database),                        // /sql: run sql/identity-provider.{postgres,sqlite}.sql; default in memory
})
// your login page: GET /connect/interactions/{id}, then POST …/login (the user's token), …/consent or …/abort; go to redirectTo
await revokeConsent(userId, clientId)                   // "connected apps": forgets the scopes, revokes the refresh tokens
setInterval(prune, 60 * 60_000)                          // deletes expired codes and tokens (or from your job scheduler)

// SAML service providers sign in through the same provider
const saml = samlIdentityProvider({ provider, issuer, findAccount, signingCertificatePem, signingKeyPem, serviceProviders })
// and add samlClients(issuer, serviceProviders) to identityProvider's clients

// SCIM: provisioning from Entra ID or Okta into your users
// your stores keep userName / displayName unique, throwing ScimError(409, 'uniqueness')
const scim = scimHandler(scimService(myUserStore, myGroupStore), { authenticate: bearer({ issuer: 'https://id.example.com', audience: 'scim' }) })

http.createServer((req, res) => scim(req, res, () => saml(req, res, () => handler(req, res))))
```

- **Provider**: the endpoints under `/connect/*` and discovery at both well-known paths. PKCE is required; refresh
  tokens rotate; consent is remembered per user and client, and first-party clients skip it. Access tokens are JWTs
  for `tars` or the `resource` asked for (RFC 8707). Clients come from `clients`, dynamic registration (with
  `registrationAccessToken`) or a client ID metadata document URL (public hosts only); secrets are kept as SHA-256
  hashes. With an access token, the scopes' claims are at UserInfo, not in the ID token.
- **Stores**: the tables of Tars for .NET (`tars_idp_client`, `tars_idp_consent`, `tars_idp_artifact`), so both share
  one schema; codes and tokens are read only by the engine that wrote them. Expired rows are not deleted yet: delete
  `WHERE expires_at < now` on a schedule.
- **SAML**: `/saml/metadata` and `/saml/sso`; requests are checked (issuer, ACS URL, destination, 3-minute window,
  replay, signature when required) before anything is posted back. The key is RSA with a certificate, apart from the
  token key.
- **SCIM**: `/scim/v2/Users`, `/Groups` and the discovery endpoints; the store is yours (`find`, `list`, `create`,
  `replace`, `delete`), `memoryScimStore` for tests. A request without the `scim` scope gets `403`.
- **Interop**: `examples/identity-provider`, with `TARS_DOTNET_IDENTITY_PROVIDER_EXAMPLE` set to the built
  `dotnet/examples/Pottmayer.Tars.Examples.IdentityProvider` dll, has each side's tokens verified by the other and each
  side's SAML responses read by the other's SP library (samlify, ITfoxtec).

## Multitenancy

```ts
const resolution = { sources: [claimSource(), headerSource(), subdomainSource('app.example.com')] }
app.use(tarsUser(bearer({ issuer, audience })))
app.use(tarsTenant(resolution)) // Fastify: app.register(tarsTenant, resolution); Next.js: withTarsTenant(handler, resolution)
app.get('/cards', tenantRequired, handler) // a 400 without a tenant; or requireTenant() anywhere

// a database per tenant (or a schema, a client, anything): created once per tenant, reached through the current one
const tenantDb = forTenant((key) => { const database = pgDatabase(pools.for(key)); return { unitOfWork: database.unitOfWork, outbox: sqlOutbox(database) } })
const unitOfWork = forTenant(() => tenantDb.unitOfWork)
const outbox = forTenant(() => tenantDb.outbox)

// jobs and relays per tenant: each runs as its tenant, timers included
await forEachTenant(await tenants.list(), () => outboxRelay({ outbox, transport }).start())
```

- **Resolution**: every source is read, and those that name a tenant must name the same one: the token says `acme`
  and `X-Tenant-Key` says `globex` is a 403 `Tars.TenantMismatch`, so a header can't move a signed-in user to another
  tenant. Without a tenant the request runs without one; `tenantRequired`, `tenantRequiredHook`, `tenantGuard`
  (NestJS) or `{ required: true }` answer a 400 `Tars.TenantRequired`. `load` builds the tenant (code, properties)
  from your store.
- **Subdomain**: the one label in front of the base domain, so the base domain itself names no tenant.
- **Propagation**: events carry the current tenant and handlers run as the event's tenant (through the outbox too);
  `tenantHeaders()` gives `X-Tenant-Key` for an outgoing call.
- **Isolation**: a database or a schema per tenant is `forTenant`; a shared table with a tenant column stays in your
  repositories, filtered by `requireTenant().key`.

## Feature flags

```ts
const flags = featureFlags({
  catalog: featureFlagCatalog(
    [{ key: 'finances' }, { key: 'finances.import', parent: 'finances' }, { key: 'finances.open-banking', defaultOn: false, parent: 'finances' }],
    notesFlags, // each module declares its own
  ),
  store: { overrides: () => db.featureFlagOverrides() }, // Record<key, boolean>; or memoryFeatureFlagStore()
  cache: redisCache(redis), // optional: shared, so invalidate() reaches every instance
})
await OpenFeature.setProviderAndWait(flags.provider) // @openfeature/server-sdk
const features = OpenFeature.getClient()

if (await features.getBooleanValue('finances.import', false)) { /* ... */ }
app.post('/imports', requireFeature(features, 'finances.import'), handler) // Fastify: featureHook; NestJS: featureGuard; Next.js: withFeature
authorization({ catalog, store, features: (key) => features.getBooleanValue(key, false) })
```

- **Global, not per user**: a flag turns a module or a capability off for everyone; per-user rules are permissions.
- **Parents**: a flag is on when its override (or default) is on and so is every ancestor's: `finances` off turns
  `finances.import` off. The catalog refuses blank or duplicate keys, unknown parents and cycles when it is built.
- **Reads through OpenFeature**, so another provider (flagd, Unleash, a vendor) could replace the Tars flags without
  touching the code that reads them. The provider answers like .NET's: reason `STATIC` (stored override), `DEFAULT`
  (declared default) or `DISABLED` (an ancestor is off), variant `on`/`off`; an undeclared key answers the caller's
  default with `FLAG_NOT_FOUND` (the guards read it as off), another type with `TYPE_MISMATCH`.
- **Overrides**: the store only reads them; write them in your own unit of work (with an audit entry), then call
  `invalidate()`. They are cached for 5 minutes (`ttlMs`); overrides of keys no longer declared are ignored.
- **Off**: a 404 `Tars.FeatureDisabled`, answered by tars-http's error handler like any other Tars error.

## Communication

```ts
const email = process.env.NODE_ENV === 'production'
  ? smtpEmailSender({ host: 'smtp.example.com', username, password, from: 'noreply@example.com', fromName: 'Example' })
  : loggingEmailSender()
await email.send({ to: ['ana@example.com'], subject: 'Welcome', body: '<h1>Hi</h1>', html: true })

const bots = telegramBots({ default: { token: process.env.TELEGRAM_TOKEN! }, assistant: { token: process.env.ASSISTANT_TOKEN! } })
await bots.get().sendMessage({ chatId, text: escapeMarkdownV2('Done (09:00)!'), parseMode: 'MarkdownV2', keyboard: [[callbackButton('Undo', 'undo:42')]] })
const updates = await bots.get('assistant').getUpdates(offset, 30) // offset: the last updateId + 1, kept by you

app.post('/telegram', (req, res) => {
  if (!isValidSecretToken(req.get(SECRET_TOKEN_HEADER), secret)) return void res.sendStatus(401)
  handle(parseUpdate(req.body))
  res.sendStatus(200)
})
```

- **Transport only**: nothing queues, retries or persists. A sender throws when delivery fails; a `TelegramError` says
  whether retrying can help (`permanent`: every 4xx but 429) and how long Telegram asked to wait (`retryAfterSeconds`).
  The polling offset is yours to keep.
- **E-mail**: SMTP opens a connection per message, requires STARTTLS by default (`startTls: false` for TLS on 465 or an
  open relay such as Mailpit), and authenticates only when `username` is set. Options are checked when the sender is
  built.
- **Telegram**: one consumer per token (a second poller, or polling while a webhook is set, is a 409), so give each bot
  its own token. Updates come normalized (a caption is the text, a photo is its largest size); `parseUpdate` does the
  same for a webhook body. `downloadFile` buffers the file: fine under the public API's 20 MB limit. The token never
  appears in an error message, and client spans mask it (see Observability). Not yet: editing or deleting messages,
  sending photos or documents, reply keyboards, other update kinds.

## AI

```ts
const chat = aiProviders({ gemini: geminiChat({ apiKey: process.env.GEMINI_API_KEY }) }).get(user.aiProvider)
const completion = await chat.complete({
  model: 'gemini-3-flash',
  messages: [systemMessage('Turn requests into one tool call.'), userMessage('me lembra do dentista amanhã às 9')],
  tools: [{ name: 'create_reminder', description: 'Creates a reminder.', parameters: { type: 'object', properties: { title: { type: 'string' } } } }],
  temperature: 0,
  apiKey: user.geminiKey, // optional: the user's own key
})
for (const call of completion.toolCalls) run(call.name, validate(call.arguments)) // the model never runs anything itself
for await (const update of chat.stream(request)) if (update.textDelta) write(update.textDelta)

const speech = geminiSpeech({ apiKey })
const audio = await speech.synthesize({ model: 'gemini-2.5-flash-preview-tts', text: 'Pronto.', voice: 'Kore', style: 'calm' })

// MCP, with the official SDK: register the tools, then apply the permissions
server.registerTool('notes_delete_page', { description: 'Deletes a page.', inputSchema: { id: z.string() } }, toolErrors(deletePage))
mcpPermissions(server, authz, { notes_delete_page: ['notes.pages.delete'] })
```

- **Transport only**: no conversation history, no prompts, no persistence. The model and the key come with each
  request, so one client serves every model and every user can bring their own key.
- **Failures**: an `AiError` with `permanent` (a bad key, request or model: stop) or not (unreachable, overloaded).
  Gemini retries 408, 429, 5xx and network failures 3 times with backoff and jitter, honouring `Retry-After`
  (`maxRetries: 0` turns it off).
- **Tool calls**: keep the assistant message as it came and send it back with the results (`toolMessage`, in the
  order of the calls): Gemini 3 needs each call's signature to go on.
- **Speech**: `synthesize` returns a WAV (raw PCM wrapped, or a whole WAV as it came); `stream` yields 16-bit PCM pieces
  as they are generated, so playback can start at once. `GEMINI_VOICES` lists the voices.
- **MCP**: `tools/list` leaves out what the current user (tars-user-context) may not use and `tools/call` answers it
  as an unknown tool; a permission for a tool that is not registered stops the server. `toolErrors` returns a
  `TarsError` as `isError` with `code: detail`. The transport and authentication are the app's: run the transport's
  `handleRequest` after `tarsUser`.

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
  examples/webhooks/     sends and receives over SQLite, and against the .NET example
  examples/grpc/         an Orders service on grpc-js, and calls to and from the .NET example
  examples/identity-provider/  the OIDC provider and SAML IdP, each verified by the .NET example and the other way round
```

Inside `src/`, one file per responsibility, named for what it holds (`options.ts`, `errors.ts`, `store.ts`,
`memory-store.ts`, `service.ts`), and a subfolder when a part has several files (`filter/`, `delivery/`). Closely
related helpers share a file: a file per function is too far, and 20 to 40 lines is fine. `index.ts` only re-exports, so
the package's surface is what it lists; a subpath entry (`fastify.ts`, `sql.ts`) holds just its adapter. A package well under
~80 lines with a single responsibility can stay one file. Where a .NET twin exists, mirror its names.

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
