## [0.20.1](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.20.0...dotnet-v0.20.1) (2026-12-19)

### Bug Fixes

* **dotnet/security:** pin Microsoft.Bcl.Cryptography to 10.0.16 ([#185](https://github.com/leonardopottmayer/tars/issues/185)) ([e2e97b8](https://github.com/leonardopottmayer/tars/commit/e2e97b8b8db167faa0f20ea493f5186db1ee5d71))

## [0.20.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.19.1...dotnet-v0.20.0) (2026-12-19)

### Features

* **dotnet/security:** add EF Core stores for the identity provider ([f1286f3](https://github.com/leonardopottmayer/tars/commit/f1286f329adb7d9ca75910e4256fef2e7d329a17))
* **dotnet/security:** add the OAuth 2.1 / OpenID Connect provider ([5b5463b](https://github.com/leonardopottmayer/tars/commit/5b5463b754cd9c441bad9ecab4bc879cdbd0bcd2))
* **dotnet/security:** add the SAML 2.0 identity provider ([88627bc](https://github.com/leonardopottmayer/tars/commit/88627bcd2614b339880c2c29f45ca5767055e513))
* **dotnet/security:** add the SCIM 2.0 service provider ([0b724c8](https://github.com/leonardopottmayer/tars/commit/0b724c8f326a8ba3a7480d258d14c3b840923a5c))
* **dotnet/security:** let an API be the resource for provider tokens ([88c85fe](https://github.com/leonardopottmayer/tars/commit/88c85fe703a94dc009a3ee8456618826d029797b))
* **node/identity-provider:** add the OAuth 2.1 / OpenID Connect provider, SCIM and SAML packages ([20ca93b](https://github.com/leonardopottmayer/tars/commit/20ca93be50c76b39982c7bc0a1bfffb3d498482c))

### Bug Fixes

* **dotnet/security:** accept a configured resource without a path ([d99bd39](https://github.com/leonardopottmayer/tars/commit/d99bd39a369ed55274a03cdb40ac4881095de06c))
* **node/identity-provider:** expire refresh tokens after 14 days without use ([2b59223](https://github.com/leonardopottmayer/tars/commit/2b59223970059432959293ddab42b440224071b0))
* **node/identity-provider:** refuse a second concurrent redemption of a code ([243a4f8](https://github.com/leonardopottmayer/tars/commit/243a4f806ea5ae2303acc5e8bce30b2c0978f120))
* **node/identity-provider:** share the .NET tables and close the spec deviations ([4f7608c](https://github.com/leonardopottmayer/tars/commit/4f7608c625805a922e15ccc17dce445f669d9ba1))
* **node/identity-provider:** write client flags as text PostgreSQL reads as booleans ([a2eaf25](https://github.com/leonardopottmayer/tars/commit/a2eaf25da3c6d267e90de78743efb3993f45639e))
* **spec/identity-provider:** close the provider's known limitations in both stacks ([e55e43e](https://github.com/leonardopottmayer/tars/commit/e55e43ec724b161098f535201485dece2a035982))

## [0.19.1](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.19.0...dotnet-v0.19.1) (2026-12-18)

### Bug Fixes

* **dotnet/security:** register the authorization gate as scoped ([ad0fe88](https://github.com/leonardopottmayer/tars/commit/ad0fe888abf124bd02a3dd62d223beec2652b492))

## [0.19.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.18.0...dotnet-v0.19.0) (2026-12-18)

### ⚠ BREAKING CHANGES

* **dotnet/security:** PasskeysOptions moved to the Pottmayer.Tars.Security.Passkeys.Options namespace (package Pottmayer.Tars.Security.Passkeys) and TotpOptions to Pottmayer.Tars.Security.Totp.Options (package Pottmayer.Tars.Security.Totp).

### Features

* **dotnet/examples:** a gRPC example app with end-to-end tests ([a301dc4](https://github.com/leonardopottmayer/tars/commit/a301dc473046449e9cb7cd82239a43ae1fb5aded))
* **dotnet/examples:** a webhooks example app with end-to-end tests ([cd944f9](https://github.com/leonardopottmayer/tars/commit/cd944f9beba7e44a751d43dc0248a691530a47e2))
* **dotnet/security:** signature algorithms with an ed25519 adapter over BouncyCastle ([5b522d5](https://github.com/leonardopottmayer/tars/commit/5b522d5374070dc5ed9d5c0dd6066cba3614c27c))
* **dotnet/webhooks:** deliver webhooks through an EF Core outbox with the Standard Webhooks schedule ([7843a93](https://github.com/leonardopottmayer/tars/commit/7843a9308c8dcc7cd9160be1e7e0148dae4956fc))
* **dotnet/webhooks:** receive webhooks in ASP.NET Core with verification and duplicate detection ([58e1ee8](https://github.com/leonardopottmayer/tars/commit/58e1ee88b97f448db8796134234fc3176eebbf52))
* **dotnet/webhooks:** sign and verify Standard Webhooks and RFC 9421 signatures ([4d1760a](https://github.com/leonardopottmayer/tars/commit/4d1760a424311c7a487c8813b29f78a7117cf621))
* **dotnet/webhooks:** trust per-source keys for RFC 9421 and purge delivered messages ([cf54c66](https://github.com/leonardopottmayer/tars/commit/cf54c666266bb651d00fb49e07ac1ae9c0e83e44))
* **dotnet/web:** realtime hub with SSE and WebSocket endpoints, a Redis backplane, and gRPC error and permission interceptors ([187f0bb](https://github.com/leonardopottmayer/tars/commit/187f0bb714fbf39dd2a5c7d8b54e7c3c0368fbc6))
* **node/examples:** a gRPC example and a .NET interop test ([7bb2b89](https://github.com/leonardopottmayer/tars/commit/7bb2b8923f37f860a54c2b993dde1d7a16eb3a94))
* **node/examples:** a webhooks example and a .NET interop test ([6a06906](https://github.com/leonardopottmayer/tars/commit/6a06906e5ce02ad7695fe9a50ad82557194c6cdc))
* **node/webhooks:** deliver webhooks from SQL on the Standard Webhooks schedule and receive them with duplicate detection ([3d2c1ad](https://github.com/leonardopottmayer/tars/commit/3d2c1ad2b694d05a4bf971468738610f50897e7f))
* **node/webhooks:** sign and verify Standard Webhooks and RFC 9421 signatures ([9f66a66](https://github.com/leonardopottmayer/tars/commit/9f66a6661ee05fa7bdaef49480d5f791d4850415))
* **node/webhooks:** trust per-source keys for RFC 9421 and purge delivered messages ([767b4ed](https://github.com/leonardopottmayer/tars/commit/767b4ed4d9b26068f5aadef7e8c931c296da0d35))
* **node:** tars-realtime for SSE and WebSocket push, and tars-grpc for Tars errors over @grpc/grpc-js ([6d9fe13](https://github.com/leonardopottmayer/tars/commit/6d9fe13fec2f03ea020bbc92e61c0374792bee59))
* **spec:** realtime push over Server-Sent Events and WebSocket, and Tars errors over gRPC ([729774b](https://github.com/leonardopottmayer/tars/commit/729774b8862816eabd8a6d53b1242aaaf06b3e8d))
* **spec:** webhooks contract with Standard Webhooks and RFC 9421 signatures ([db006d9](https://github.com/leonardopottmayer/tars/commit/db006d9d5d793a435702c8515f41c9714e1a5565))

### Bug Fixes

* **dotnet/security:** stop disposing the shared ES256 test key ([2aff9cb](https://github.com/leonardopottmayer/tars/commit/2aff9cbc714e54a9155568d1310ec3b92d296a59))
* **dotnet/webhooks:** list endpoints on SQLite ([f5bfac5](https://github.com/leonardopottmayer/tars/commit/f5bfac558e49dc146a0f0e9e96579ab7e1b3274a))
* **node/data-mongodb:** require mongodb 7.9 or later ([a787e5d](https://github.com/leonardopottmayer/tars/commit/a787e5d3ffc29a5f5eceb7c0863e57b8788bc030))
* **spec:** pin the query parameter encoding of RFC 9421 signatures ([a2c6713](https://github.com/leonardopottmayer/tars/commit/a2c671370dd9e3524f8ef31746433bd7a6cacbc2))
* **spec:** use the right weekday in the Retry-After vector ([0ea1fcb](https://github.com/leonardopottmayer/tars/commit/0ea1fcb1aaaefeead13594f3c0f7d9e03b1cb350))

### Code Refactoring

* **dotnet/security:** keep the passkeys and totp options in the implementation projects ([ed482bd](https://github.com/leonardopottmayer/tars/commit/ed482bd37b63403573764b7e2012d23a15c3ff68))

## [0.18.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.17.0...dotnet-v0.18.0) (2026-12-17)

### ⚠ BREAKING CHANGES

* **spec:** spans and logs carry the correlation id as tars.correlation_id instead of
CorrelationId; dashboards, alerts and log searches that filter by CorrelationId must use the new name.
* **node/feature-flags:** featureFlags() no longer has isEnabled and require; set flags.provider on
OpenFeature and read with client.getBooleanValue. The guards take the client instead of the flags,
tars-authorization's features becomes (key) => client.getBooleanValue(key, false), and an
undeclared key now reads as off instead of throwing.
* **dotnet/feature-flags:** IFeatureFlags.IsEnabledAsync is gone; read a flag with OpenFeature's
IFeatureClient.GetBooleanValueAsync. [RequiresFeature] and feature-gated permissions need
AddOpenFeature(o => o.AddHostedFeatureLifecycle().AddTarsFeatureFlagProvider()), and an undeclared
key now reads as off instead of throwing.

### Features

* **dotnet/feature-flags:** read flags through OpenFeature, with a Tars provider ([deab01b](https://github.com/leonardopottmayer/tars/commit/deab01ba350a1cc52fe709ea9fadbf9b8cfe2ccc))
* **dotnet/messaging:** describe a service's events as an AsyncAPI 3.0 document ([d6f4d7b](https://github.com/leonardopottmayer/tars/commit/d6f4d7bc97ab3431f0cfeddb149b67599084f875))
* **dotnet/security:** TOTP second factor with an Otp.NET engine ([2e96193](https://github.com/leonardopottmayer/tars/commit/2e961938c16a8ab848d59cf01509c8d5245720d0))
* **node/feature-flags:** read flags through OpenFeature, with a Tars provider ([f28a9cd](https://github.com/leonardopottmayer/tars/commit/f28a9cd4d15f14f3830375cefaf54872acd5e61a))
* **node/http:** describe the Tars errors in an OpenAPI document ([0f20b6c](https://github.com/leonardopottmayer/tars/commit/0f20b6ca18cd7dcbcc5f04c92f38bd8ef5b71064))
* **node/messaging-kafka:** a readiness check for tars-health ([0edb86c](https://github.com/leonardopottmayer/tars/commit/0edb86c9f415caa76872e2de106f5138ddfda590))
* **node/messaging:** describe a service's events as an AsyncAPI 3.0 document ([612e0fa](https://github.com/leonardopottmayer/tars/commit/612e0fae20e0003a902942f0c4104eede00174c9))
* **node/totp:** TOTP second factor with an otpauth engine ([36d021f](https://github.com/leonardopottmayer/tars/commit/36d021f1132241cd10088caa1d13efa5e9e066dc))
* **spec:** the correlation id is the attribute tars.correlation_id ([b47a2f9](https://github.com/leonardopottmayer/tars/commit/b47a2f9b8528e5e04b5931420a283d1cd403e5a2))
* **spec:** the TOTP contract and its conformance vectors ([1029cd9](https://github.com/leonardopottmayer/tars/commit/1029cd98597a7a3356a1a3c89693f36e5bc037fa))

### Bug Fixes

* **node/messaging-kafka:** accept a client config without brokers ([7be7e52](https://github.com/leonardopottmayer/tars/commit/7be7e520a1abb4a74180aa14861dee2d54dbcad9))
* **node/messaging-kafka:** close() no longer hangs when Kafka was never reached ([b03ac6f](https://github.com/leonardopottmayer/tars/commit/b03ac6facfec0dba2b472d7d222130b036509bd3))
* **node:** keep node-pre-gyp on tar 7 ([53b2884](https://github.com/leonardopottmayer/tars/commit/53b2884ebd5d5a81bf142ce2dff92769664a9cab))
* **node:** move off the versions the Dependabot alerts name ([58c4afa](https://github.com/leonardopottmayer/tars/commit/58c4afa2737be3f47286632391742010c94359ca))
* **node:** skip scarf's install telemetry from swagger-ui-dist ([b55a0d2](https://github.com/leonardopottmayer/tars/commit/b55a0d27627835c04c788529293f59aefbb587d8))

## [0.17.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.16.0...dotnet-v0.17.0) (2026-12-16)

### ⚠ BREAKING CHANGES

* **dotnet/authorization:** IPermissionChecker.Invalidate and InvalidateAll become InvalidateAsync and
InvalidateAllAsync, and AddTarsPermissionChecker needs an ICacheStore registered.

### Features

* **dotnet/web:** health checks for ASP.NET Core, with checks for databases and Redis ([95512b5](https://github.com/leonardopottmayer/tars/commit/95512b53bac295091c1840d8fdc106446522f379))
* **node/health:** health checks for Express, Fastify, NestJS and the Fetch API ([f568990](https://github.com/leonardopottmayer/tars/commit/f568990a0e9361a38611f177a397f3e33ee2dcd2))
* **spec:** health checks, pinned to the IETF draft health+json -06, with conformance vectors ([2e71f77](https://github.com/leonardopottmayer/tars/commit/2e71f7797e34bb2df4d31ea8ebb3932edf020dfd))

### Bug Fixes

* **dotnet/authorization:** cache effective permissions in the ICacheStore, with async invalidation ([87efd4d](https://github.com/leonardopottmayer/tars/commit/87efd4d8cb706d3cf621e8d5c2342207d4a747b5))

## [0.16.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.15.0...dotnet-v0.16.0) (2026-12-15)

### Features

* **caching:** an atomic increment in .NET and Node ([6475db2](https://github.com/leonardopottmayer/tars/commit/6475db2de6e2ada69007dc9e00f6038764d0a785))
* **dotnet/web:** rate limits for ASP.NET Core ([3c41970](https://github.com/leonardopottmayer/tars/commit/3c41970ecc1dd29cc796d913fa66145f1ce951d5))
* **node/rate-limit:** rate limits for Express, Fastify, NestJS and the Fetch API ([9fe64bf](https://github.com/leonardopottmayer/tars/commit/9fe64bfa05425920bc33e33e2cdd60f43f05b047))
* **spec:** rate limits in full, pinned to the IETF draft -12, with conformance vectors ([356d171](https://github.com/leonardopottmayer/tars/commit/356d171ae3bcda670f4744e06d339bbf33905bf3))

## [0.15.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.14.0...dotnet-v0.15.0) (2026-12-15)

### Features

* **caching:** an atomic set-if-absent in .NET and Node ([ec67daa](https://github.com/leonardopottmayer/tars/commit/ec67daa400782422da134a593895132a64596ce1))
* **dotnet/web:** Idempotency-Key for ASP.NET Core ([989b667](https://github.com/leonardopottmayer/tars/commit/989b6672530f15752862386d4eed8ba0399c4869))
* **node/idempotency:** Idempotency-Key for Express, Fastify, NestJS and the Fetch API ([697f925](https://github.com/leonardopottmayer/tars/commit/697f92567a965902f6a877c2220a974217ec4e99))
* **spec:** Idempotency-Key in full, with conformance vectors ([37f48b5](https://github.com/leonardopottmayer/tars/commit/37f48b55d9731cfad4c2e6d0135903639cb67c94))

## [0.14.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.13.1...dotnet-v0.14.0) (2026-12-15)

### Features

* **dotnet/security:** passkeys, with a Fido2NetLib engine ([57faaa6](https://github.com/leonardopottmayer/tars/commit/57faaa63ac9b48f2d816e177570240e974f2318e))
* **node/security:** passkeys, with a SimpleWebAuthn engine ([50416a1](https://github.com/leonardopottmayer/tars/commit/50416a12ce014eee9f920719432681b07fabc09b))
* **spec:** passkeys contract with recorded ceremonies ([1a606d0](https://github.com/leonardopottmayer/tars/commit/1a606d099071a50540711ce1270182cf4732bba4))

## [0.13.1](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.13.0...dotnet-v0.13.1) (2026-12-15)

### Features

* **node/ai-gemini:** Gemini chat and speech over fetch ([d9507a6](https://github.com/leonardopottmayer/tars/commit/d9507a65df6a81bc439f98b081ae4d0e65d44771))
* **node/ai-mcp:** permissions and Tars errors for the tools of an MCP server ([2ed4df2](https://github.com/leonardopottmayer/tars/commit/2ed4df2d6a99c7816f559f5c610d2161ce9f771b))
* **node/ai:** chat and speech contracts, AiError, providers by name ([61098ab](https://github.com/leonardopottmayer/tars/commit/61098abcd22af15f918b99ac59c1179e1eda1f7c))
* **node/email:** one EmailSender, a logging sender, and SMTP over nodemailer ([ca99a2f](https://github.com/leonardopottmayer/tars/commit/ca99a2f4523ca0895b80eac2acc8918ad0044225))
* **node/feature-flags:** global switches declared in code, overrides from your store ([11801b2](https://github.com/leonardopottmayer/tars/commit/11801b2011873e0499705f7899dd7f782e9b16ed))
* **node/observability:** client spans mask a Telegram bot token ([aefbe08](https://github.com/leonardopottmayer/tars/commit/aefbe0845d62f8b695229a9882104887484ac43e))
* **node/telegram:** a stateless Bot API client over fetch ([97bfadf](https://github.com/leonardopottmayer/tars/commit/97bfadf3e3c10319205859cb5cc1022d3c6495c5))

### Bug Fixes

* **dotnet:** Bump the nuget group with 4 updates ([d75de9b](https://github.com/leonardopottmayer/tars/commit/d75de9b0d3646e43f35a9c156f55fbe3111e855e))

## [0.13.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.12.0...dotnet-v0.13.0) (2026-12-14)

### ⚠ BREAKING CHANGES

* **dotnet/multitenancy:** resolvers no longer stop at the first that resolves; sources that disagree are
refused. The tenant middleware needs an IHttpErrorMapper registered.

### Features

* **dotnet/multitenancy:** sources must agree on the tenant, and endpoints can require one ([26c84ae](https://github.com/leonardopottmayer/tars/commit/26c84aee0635a7b2a5becb919f7259442c33bbf3))
* **node/authorization:** permissions per action, as spec/permissions.md says ([dfbd312](https://github.com/leonardopottmayer/tars/commit/dfbd3122551480329e160134cf6dc7d6a0d89725))
* **node/data-protection:** secrets encrypted at rest, as .NET does ([17f7c26](https://github.com/leonardopottmayer/tars/commit/17f7c26c7550289102c10594fa1a3fe7f5937486))
* **node/identity:** access tokens, refresh tokens, revocation and magic links ([24bbdb0](https://github.com/leonardopottmayer/tars/commit/24bbdb0205b552b8934844fd8f513c930acf3ffd))
* **node/identity:** the sign-in endpoints, as .NET maps them ([a1d59b8](https://github.com/leonardopottmayer/tars/commit/a1d59b840268b12a92e6e2b1f38374f8a9d1df36))
* **node/messaging:** events carry the current tenant, and handlers run as theirs ([e09928a](https://github.com/leonardopottmayer/tars/commit/e09928a9572c14b13268aa7a6eceb277ba8e73e7))
* **node/multitenancy:** the current tenant, resolved as spec/headers.md says ([88ea9b7](https://github.com/leonardopottmayer/tars/commit/88ea9b71a81d6247516e4686aeab54d06fd37ca9))
* **node/user-context:** read the access token from a cookie too ([e1c1d0b](https://github.com/leonardopottmayer/tars/commit/e1c1d0bf95a86d3d7d4b015b6d5a53d9fc79af72))

## [0.12.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.11.1...dotnet-v0.12.0) (2026-12-13)

### Features

* **dotnet/messaging:** the outbox relay on five databases ([a247e3b](https://github.com/leonardopottmayer/tars/commit/a247e3b99daa1dbcbf7c8b78de5063f5ce38d99d))
* **node/context:** hooks for tracing, shared across copies ([945dd4a](https://github.com/leonardopottmayer/tars/commit/945dd4a2544414b32ca6a6e3e5573e77992ceda6))
* **node/core:** TarsError and the Problem Details of an error ([64b00c6](https://github.com/leonardopottmayer/tars/commit/64b00c68384990214f5488c403891876dbf287c0))
* **node/data-mongodb:** the unit of work and the outbox and inbox on MongoDB ([7230e47](https://github.com/leonardopottmayer/tars/commit/7230e47be0a25cb701dca7784ea53005ca48ae88))
* **node/data-sql:** connectors for the Node drivers and ORMs ([9b00fae](https://github.com/leonardopottmayer/tars/commit/9b00fae5ac07c75713f8395ff867312a23187cfc))
* **node/data-sql:** the outbox and inbox in SQL, for five databases ([486530c](https://github.com/leonardopottmayer/tars/commit/486530c576f662bd5b2b76e29bdaddd5e0b55342))
* **node/data:** the unit of work, the outbox and the inbox as ports ([021dac8](https://github.com/leonardopottmayer/tars/commit/021dac827789e796def6ebfd47489a7065ec279e))
* **node/http:** Problem Details, validation, JSON and the envelope ([29723fa](https://github.com/leonardopottmayer/tars/commit/29723fa0eeed1ba2dd13e9d1cb76d16876ce48ec))
* **node/messaging-kafka:** the Kafka transport ([c287023](https://github.com/leonardopottmayer/tars/commit/c287023b0bf2c058c2a392b50b2135e9894dfeb7))
* **node/messaging-rabbitmq:** the RabbitMQ transport ([42453db](https://github.com/leonardopottmayer/tars/commit/42453db8bb8e41a6682621cdc6ff02cbf88166cb))
* **node/messaging:** integration events, wire formats and the bus ([51fc1f9](https://github.com/leonardopottmayer/tars/commit/51fc1f952a17a079c0efb43b2bbe8e2116604da3))
* **node/observability:** OpenTelemetry tied to the request context ([b604576](https://github.com/leonardopottmayer/tars/commit/b604576abf8d2681a45d704e501077c6157ccba4))
* **node/user-context:** the current user from a verified access token ([abaf7fb](https://github.com/leonardopottmayer/tars/commit/abaf7fbfa42c430d1d63adf42f4cc575cf98fb21))

### Bug Fixes

* **node:** Node types in the Next.js example ([e94a67b](https://github.com/leonardopottmayer/tars/commit/e94a67b4a42fe3994b5d4f505befddb21a82bf18))

## [0.11.1](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.11.0...dotnet-v0.11.1) (2026-12-12)

### Features

* **node:** monorepo and tars-core ([38755e9](https://github.com/leonardopottmayer/tars/commit/38755e90621a81e29fdf63789b3e541e52d0db5b))
* **node:** tars-caching ([29e9014](https://github.com/leonardopottmayer/tars/commit/29e9014b68f1f8e3a54c51670421548d8a8dace6))
* **node:** tars-config ([19a3fe9](https://github.com/leonardopottmayer/tars/commit/19a3fe980c9c1fc200cd94cae25e5e2c5df2c17a))
* **node:** tars-context ([a029309](https://github.com/leonardopottmayer/tars/commit/a029309b58423eb2dc6d808ffd0463aa24805731))
* **node:** tars-di ([eda0863](https://github.com/leonardopottmayer/tars/commit/eda08637377b8d0fa6edb4db4031a61787690808))

### Bug Fixes

* Bump the nuget group with 26 updates ([ff257f5](https://github.com/leonardopottmayer/tars/commit/ff257f5c021f98dd16a22029674c2bb5e83af438))

## [0.11.0](https://github.com/leonardopottmayer/tars/compare/dotnet-v0.10.1...dotnet-v0.11.0) (2026-12-12)

### ⚠ BREAKING CHANGES

* **dotnet:** the default algorithm is ES256. An application configured
with only Jwt:SigningKey must set Jwt:Algorithm to HS256 or configure an
ES256 key in Jwt:Keys; otherwise startup fails. Validation now requires
typ at+jwt, so tokens issued before the upgrade are rejected.
* **dotnet:** RabbitMQ and Kafka now publish the Tars envelope instead
of MassTransit's by default (set DefaultFormat to
IntegrationEventContentTypes.MassTransit to keep it).
MassTransitIntegrationEventBus takes an IntegrationEventFormats. The Kafka
routing-key header is now tars-routing-key.
* **dotnet:** HttpErrorResponse and HttpFieldError are replaced by
HttpProblem and HttpProblemError, and IHttpErrorMapper returns HttpProblem.
Success responses are no longer wrapped by default: WebHttpOptions.Enabled
is now UseEnvelope (default false), and errors are never wrapped.
Validation errors answer 400 and business errors 422. The codes
permission.denied and feature.disabled become Tars.PermissionDenied and
Tars.FeatureDisabled.
* **dotnet:** every event registered in IIntegrationEventTypeRegistry
(brokers and the outbox) must declare [IntegrationEventName] with a name
that follows the spec (area.event-name, lowercase, words joined by '-').
A missing or invalid name fails at startup.

### Features

* **dotnet:** add the inbox for effectively-once event processing per handler ([681d770](https://github.com/leonardopottmayer/tars/commit/681d7707f4c09a92311ea1028032d3bd8e9f9749))
* **dotnet:** answer every error with RFC 9457 Problem Details and drop the default envelope ([9ae1076](https://github.com/leonardopottmayer/tars/commit/9ae1076e3d43135435e611a81a7b9c43e2fd6645))
* **dotnet:** apply the spec's JSON conventions (decimal and long as strings, kebab-case enums) ([e593bd9](https://github.com/leonardopottmayer/tars/commit/e593bd94348e25485ead4e00219d1162b485965c))
* **dotnet:** choose between Problem Details and the Tars error envelope ([7b0e52e](https://github.com/leonardopottmayer/tars/commit/7b0e52ea2d641d3c6bb46e2e4bf03fa1f1bbd801))
* **dotnet:** configurable event wire formats (Tars envelope by default, CloudEvents, MassTransit) ([dc56c71](https://github.com/leonardopottmayer/tars/commit/dc56c7126168d507f8d987e3518dd13ce70ccad2))
* **dotnet:** enforce the spec's event names and permission keys, with conformance tests ([500d0d9](https://github.com/leonardopottmayer/tars/commit/500d0d947e11ac74f3a308609e9aae7b8f83f490))
* **dotnet:** sign access tokens with ES256 and publish JWKS and OIDC discovery ([c8ee764](https://github.com/leonardopottmayer/tars/commit/c8ee764b1bb67af9b367d78a8ba59df5162e7ead))

### Bug Fixes

* **dotnet:** read .NET TimeSpan strings written before the JSON conventions ([1e1dcb3](https://github.com/leonardopottmayer/tars/commit/1e1dcb38e9202c3e648f1d8ae931d6e0c7c818b7))
* **dotnet:** wrap an empty success as 200, since a 204 cannot carry a body ([5911a18](https://github.com/leonardopottmayer/tars/commit/5911a18e4b93e61d8439030cb79aa80c2ebef512))

## [0.10.1](https://github.com/leonardopottmayer/tars/compare/v0.10.0...v0.10.1) (2026-12-06)

### Bug Fixes

* **ai:** keep null properties in MCP structured content ([2ede0a9](https://github.com/leonardopottmayer/tars/commit/2ede0a9ecc9762f0bfc74ac7bd35fcebb24a44d4))

## [0.10.0](https://github.com/leonardopottmayer/tars/compare/v0.9.0...v0.10.0) (2026-12-06)

### Features

* **ai:** permissions and Result outcomes for MCP tools ([682dba4](https://github.com/leonardopottmayer/tars/commit/682dba4bdf333de38a70609058176d394b9972fc))

## [0.9.0](https://github.com/leonardopottmayer/tars/compare/v0.8.0...v0.9.0) (2026-12-06)

### Features

* **web:** describe the envelopes in OpenAPI documents ([56229e5](https://github.com/leonardopottmayer/tars/commit/56229e588dca4b10b4139ab08ab637eb6f6b6257))

## [0.8.0](https://github.com/leonardopottmayer/tars/compare/v0.7.1...v0.8.0) (2026-12-06)

### Features

* **authorization:** bound listed API keys by their permissions ([#59](https://github.com/leonardopottmayer/tars/issues/59)) ([d281311](https://github.com/leonardopottmayer/tars/commit/d281311a5b433a2b46b61a90767209119d28d6da))

## [0.7.1](https://github.com/leonardopottmayer/tars/compare/v0.7.0...v0.7.1) (2026-12-01)

### Bug Fixes

* Bump Dapper and 28 others ([#43](https://github.com/leonardopottmayer/tars/issues/43)) ([88eeace](https://github.com/leonardopottmayer/tars/commit/88eeace1ffaa5391a9d3ad41a16d2898421f4b6c))
* **communication:** send email with MailKit 5 ([#56](https://github.com/leonardopottmayer/tars/issues/56)) ([51fb886](https://github.com/leonardopottmayer/tars/commit/51fb886b806925c46592528598476e236424cc3e))

## [0.7.0](https://github.com/leonardopottmayer/tars/compare/v0.6.0...v0.7.0) (2026-11-30)

### Features

* **ai:** stream speech as it is generated ([#53](https://github.com/leonardopottmayer/tars/issues/53)) ([e6e142b](https://github.com/leonardopottmayer/tars/commit/e6e142b987cb95076d62940955085b8c4a4a724a))

## [0.6.0](https://github.com/leonardopottmayer/tars/compare/v0.5.1...v0.6.0) (2026-11-30)

### Features

* **communication:** send Telegram voice notes ([#50](https://github.com/leonardopottmayer/tars/issues/50)) ([384b1b8](https://github.com/leonardopottmayer/tars/commit/384b1b875183dfc55390551e041031d52ade02d5))

## [0.5.1](https://github.com/leonardopottmayer/tars/compare/v0.5.0...v0.5.1) (2026-11-30)

### Bug Fixes

* **ai:** keep Gemini's WAV payload instead of wrapping it again ([#47](https://github.com/leonardopottmayer/tars/issues/47)) ([6256a47](https://github.com/leonardopottmayer/tars/commit/6256a472ca995ede7ef38c74afac2c077ad7714e))

## [0.5.0](https://github.com/leonardopottmayer/tars/compare/v0.4.0...v0.5.0) (2026-11-29)

### Features

* **ai:** speech language and director's notes for Gemini TTS ([#44](https://github.com/leonardopottmayer/tars/issues/44)) ([c987ac8](https://github.com/leonardopottmayer/tars/commit/c987ac8347b84dc7dcdb887bcec75e003b23c4a6))

## [0.4.0](https://github.com/leonardopottmayer/tars/compare/v0.3.0...v0.4.0) (2026-11-29)

### Features

* **ai:** text-to-speech family with a Gemini provider ([#39](https://github.com/leonardopottmayer/tars/issues/39)) ([7d54662](https://github.com/leonardopottmayer/tars/commit/7d54662060934ef3f19baa39003e113ad86b67c7))

## [0.3.0](https://github.com/leonardopottmayer/tars/compare/v0.2.0...v0.3.0) (2026-11-29)

### Features

* **ai:** reasoning effort and streamed completions ([#36](https://github.com/leonardopottmayer/tars/issues/36)) ([fc263e5](https://github.com/leonardopottmayer/tars/commit/fc263e584736e324b7562d734b1c51486440ffbc))

## [0.2.0](https://github.com/leonardopottmayer/tars/compare/v0.1.0...v0.2.0) (2026-11-29)

### Features

* **ai:** carry Gemini thought signatures and full token usage for multi-step tool calls ([#28](https://github.com/leonardopottmayer/tars/issues/28)) ([d81ffdb](https://github.com/leonardopottmayer/tars/commit/d81ffdb165610b13ebb5d206c8328002f5ef4526))

## [0.1.0](https://github.com/leonardopottmayer/tars/compare/v0.0.19...v0.1.0) (2026-11-06)

### Features

* add feature flags and per-action authorization ([#17](https://github.com/leonardopottmayer/tars/issues/17)) ([1eaa060](https://github.com/leonardopottmayer/tars/commit/1eaa060de805977363f45ff1689838e82e243dc9))

## [0.0.19](https://github.com/leonardopottmayer/tars/compare/v0.0.18...v0.0.19) (2026-10-26)

### Bug Fixes

* **deps:** bump dependencies within their major versions ([#12](https://github.com/leonardopottmayer/tars/issues/12)) ([36b4694](https://github.com/leonardopottmayer/tars/commit/36b4694f5a89e7fc824be2af444643400dcd029e))
