# Identity provider (v1)

Tars as an OAuth 2.1 authorization server and OpenID Connect provider: other applications, an AI agent's MCP client among them, sign their users in through a Tars application and get tokens from it. This contract fixes the Tars profile of those standards (which flows, which parameters, which claims, which defaults), so a client written against one implementation works unchanged against the other.

The provider is the issuer of [tokens](tokens.md): the same `iss`, the same signing keys, the same JWK Set. Its access tokens are the access tokens of that contract, verified the same way by every service.

Standards: OAuth 2.1 (draft-ietf-oauth-v2-1, consolidating RFC 6749, RFC 7636 PKCE and RFC 9700's security practice), OpenID Connect Core 1.0 and Discovery 1.0, RFC 8414 (authorization server metadata), RFC 9207 (`iss` in the authorization response), RFC 8707 (resource indicators), RFC 7591 (dynamic client registration), OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document), RFC 7662 (introspection), RFC 7009 (revocation), RFC 8628 (device authorization), RFC 8693 (token exchange), RFC 9449 (DPoP), RFC 9126 (pushed authorization requests), RFC 8705 (mutual TLS), RFC 9440 (the `Client-Cert` header) and, for resource servers, RFC 9728 (protected resource metadata).

## Endpoints

Paths are relative to the issuer URL. A client finds them in the metadata, never by guessing; these are the defaults.

| Endpoint | Path | Standard |
|---|---|---|
| OpenID Connect Discovery | `/.well-known/openid-configuration` | OIDC Discovery |
| Authorization server metadata | `/.well-known/oauth-authorization-server` | RFC 8414 |
| JWK Set | `/.well-known/jwks.json` | RFC 7517 |
| Authorization | `/connect/authorize` | OAuth 2.1 |
| Pushed authorization requests | `/connect/par` | RFC 9126 |
| Token | `/connect/token` | OAuth 2.1 |
| Introspection | `/connect/introspect` | RFC 7662 |
| Revocation | `/connect/revoke` | RFC 7009 |
| UserInfo | `/connect/userinfo` | OIDC Core |
| Device authorization | `/connect/device` | RFC 8628 |
| Device verification (the browser) | `/connect/verify` | RFC 8628 |
| Dynamic client registration | `/connect/register` | RFC 7591 |
| Interactions (the application's frontend) | `/connect/interactions/{id}` | Tars, below |

## Metadata

The OpenID Connect Discovery document and the RFC 8414 document are the **same JSON**, served at both paths. Besides `issuer`, `jwks_uri` and the endpoint URLs above (`authorization_endpoint`, `token_endpoint`, `introspection_endpoint`, `revocation_endpoint`, `userinfo_endpoint`, `device_authorization_endpoint`, `pushed_authorization_request_endpoint`, `registration_endpoint`), it holds:

| Member | Value |
|---|---|
| `response_types_supported` | `["code"]` |
| `response_modes_supported` | `["query", "form_post"]` |
| `grant_types_supported` | `authorization_code`, `refresh_token`, `client_credentials`, `urn:ietf:params:oauth:grant-type:device_code`, `urn:ietf:params:oauth:grant-type:token-exchange` |
| `code_challenge_methods_supported` | `["S256"]` |
| `token_endpoint_auth_methods_supported` | `client_secret_basic`, `client_secret_post`, `private_key_jwt`, `tls_client_auth`, `self_signed_tls_client_auth`, `none` |
| `token_endpoint_auth_signing_alg_values_supported` | `["ES256"]` |
| `scopes_supported` | `openid`, `profile`, `email`, `offline_access` and the application's scopes |
| `claims_supported` | the claims below |
| `subject_types_supported` | `["public"]` |
| `id_token_signing_alg_values_supported` | `["ES256"]` |
| `authorization_response_iss_parameter_supported` | `true` (RFC 9207) |
| `dpop_signing_alg_values_supported` | `["ES256"]` |
| `tls_client_certificate_bound_access_tokens` | `true` |
| `mtls_endpoint_aliases` | when the application serves mutual TLS on another host |
| `require_pushed_authorization_requests` | `false` unless configured |
| `client_id_metadata_document_supported` | `true` |

An endpoint or a grant the application turns off is left out of the metadata.

## Clients

A client has a `client_id`, its redirect URIs, the grant types and scopes it may use, an authentication method and, for a confidential client, a credential. Clients come from three places, all accepted at the same time:

1. **Configured** by the application (its own web app, a known partner). Only a configured client can be marked first-party, which skips the consent screen.
2. **Dynamic registration** (RFC 7591): `POST /connect/register` with the client metadata as JSON. Open by default; the application can require an initial access token (`Authorization: Bearer`). A registered client gets a `client_id` of 32 lowercase hex characters and, if it asked for a secret-based method, a `client_secret` of 43 base64url characters (32 random bytes). Registered clients may use only `authorization_code` and `refresh_token` unless the application allows more.
3. **Client ID Metadata Documents**: a `client_id` that is an `https` URL names a JSON document the provider fetches (below). This is what the MCP authorization spec prefers; dynamic registration stays for clients that don't support it.

Secrets are stored as hashes, never in the clear, and compared in constant time.

### Client ID Metadata Documents

A `client_id` is treated as a metadata document URL when it starts with `https://`. It is accepted only if it:

- is an absolute `https` URL with a host and a path other than `/`;
- has no fragment, no user info, no `.` or `..` path segments, and no port other than the default;
- is at most 2048 characters.

The provider fetches it with `GET`, `Accept: application/json`, no redirects followed, a 5-second timeout and a 5 KB body limit, and refuses a host that resolves to a loopback, private, link-local or otherwise non-public address (no server-side request forgery). The document is client metadata as in RFC 7591, and:

- its `client_id` must equal the URL exactly;
- `token_endpoint_auth_method` is `none` or `private_key_jwt` (with `jwks` or `jwks_uri`); shared secrets are refused, there being no one to share them with;
- `redirect_uris` is required.

The document is cached as its HTTP caching headers say, for at least 5 minutes and at most 24 hours. A client known only through its document is never first-party.

### Redirect URIs

- Compared by **exact string match** (OAuth 2.1), with one exception: for a loopback IP literal (`http://127.0.0.1`, `http://[::1]`) the port is ignored, so a native app can listen on any free port (RFC 8252, section 7.3). `localhost` is not a loopback literal and gets no exception.
- A registered redirect URI is `https`, a loopback `http` URI, or a private-use scheme with a dot in it (`com.example.app:/callback`, RFC 8252, section 7.1). No fragments, no wildcards.

## Authorization code flow

`GET` or `POST /connect/authorize`, with:

| Parameter | Rule |
|---|---|
| `response_type` | `code`; anything else is `unsupported_response_type` |
| `client_id`, `redirect_uri` | required; `redirect_uri` must match a registered one |
| `code_challenge`, `code_challenge_method` | **required for every client**; the method is `S256`, `plain` is refused |
| `scope` | space-separated; a scope the client may not use is dropped, not an error |
| `state` | passed back unchanged |
| `nonce` | required when `scope` has `openid`; copied into the ID token |
| `resource` | optional, repeatable (RFC 8707): the resource servers the token is for |
| `prompt` | `none`, `login`, `consent` (OIDC Core) |
| `max_age` | OIDC Core: forces a new login when the last one is older |
| `request_uri` | from a pushed authorization request; then the other parameters come from there |

The answer goes to `redirect_uri` with `code`, `state` and `iss` (RFC 9207), or `error`, `error_description`, `state` and `iss`. An invalid `client_id` or `redirect_uri` is never redirected to: the error is shown by the provider instead (an open redirector otherwise), and so may be any error found before the provider has checked them.

At `POST /connect/token` with `grant_type=authorization_code`, the client sends `code`, `redirect_uri` (when it sent one), `code_verifier` and its authentication. The provider checks `BASE64URL(SHA-256(ASCII(code_verifier))) == code_challenge` (RFC 7636); a verifier is 43 to 128 characters of `A-Z a-z 0-9 - . _ ~`. A code works **once**: a second use fails and revokes the tokens the first use issued.

### Pushed authorization requests

`POST /connect/par`, authenticated like the token endpoint, with the authorization parameters in the body. The answer is `201` with `{"request_uri": "urn:ietf:params:oauth:request_uri:<reference>", "expires_in": 60}`. The `request_uri` works once, only for that client. When the application or the client requires PAR, an authorization request without a `request_uri` fails with `invalid_request`.

## Resources and audience

- With `resource` (RFC 8707), the access token's `aud` is that resource URI (or the array of them). Each one must be an absolute URI without a fragment, and the application must know it as a resource, or the request fails with `invalid_target`. The token request may narrow the resources of the authorization, never widen them.
- Without `resource`, `aud` is the application's default audience.
- An MCP client always sends `resource`: the canonical URL of the MCP server.

## Scopes and claims

| Scope | Claims (ID token when no access token is issued, otherwise UserInfo) |
|---|---|
| `openid` | `sub`; makes the request an OpenID Connect one (an ID token is issued) |
| `profile` | `name`, `given_name`, `family_name`, `preferred_username`, `picture`, `locale`, `zoneinfo`, `updated_at` |
| `email` | `email`, `email_verified` |
| `offline_access` | a refresh token (below) |

The application defines its own scopes (`notes:read`, `mcp`) in a catalog with a description the consent screen shows. A claim the user doesn't have is left out, never `null`.

## Tokens

- **Access token**: exactly what [tokens](tokens.md) says (`at+jwt`, ES256, the published JWK Set), with `client_id`, `scope` (the granted scopes), `aud` from the resource, `auth_time` and `amr` of the login, and `cnf` when bound (DPoP or mutual TLS). `sub` is the user, or the `client_id` for client credentials.
- **ID token**: a JWT with `typ` `JWT`, ES256, `iss`, `sub`, `aud` (the `client_id`), `exp`, `iat`, `auth_time`, `nonce`, `amr`, `at_hash` and the claims of the granted scopes when no access token goes with it.
- **Refresh tokens, codes, device codes, `request_uri` references**: opaque strings of at least 128 random bits. Only the provider reads them; their format is up to the implementation.

The token response is RFC 6749's: `access_token`, `token_type` (`Bearer`, or `DPoP` when bound with DPoP), `expires_in`, `scope`, and `refresh_token` and `id_token` when issued, with `Cache-Control: no-store`.

### Refresh tokens

- Issued when the client may use the `refresh_token` grant and, in an OpenID Connect request, `offline_access` was granted.
- **Rotated** on every use: the answer has a new refresh token and the old one stops working. Presenting a used refresh token again revokes the whole family (every token descended from the same authorization) — someone has a copy.
- A refresh may ask for fewer scopes, never more.
- A refresh token of a public client is bound to its DPoP key when it was issued with DPoP.

### Lifetimes

| Artifact | Default |
|---|---|
| Authorization code | 60 seconds |
| `request_uri` (PAR) | 60 seconds |
| Access token | 15 minutes (the [tokens](tokens.md) default) |
| ID token | 15 minutes |
| Refresh token | 30 days, and 14 days without use |
| Device code | 10 minutes |
| Interaction | 10 minutes |

## Client credentials

`grant_type=client_credentials`, for a confidential client only. No refresh token, no ID token; `sub` and `client_id` are the client.

## Device authorization

`POST /connect/device` with `client_id` and `scope` answers `device_code`, `user_code`, `verification_uri` (`/connect/verify`), `verification_uri_complete` (with `?user_code=`), `expires_in` and `interval` (5 seconds).

`/connect/verify` without a `user_code` redirects the browser to the application's device page, where the user types the code and the page goes back to `/connect/verify?user_code=…`. With a known code, the provider starts an [interaction](#interactions-login-and-consent-screens) for it, as for an authorization request; with an unknown or expired one, it redirects to the device page with `?error=invalid_user_code`. When the interaction ends, the browser goes back to the device page with `?result=approved`, or `?error=access_denied` when the user refused.

- The **user code** is 8 characters of `BCDFGHJKLMNPQRSTVWXZ` (no vowels, no look-alikes; RFC 8628, section 6.1), shown as `XXXX-XXXX`. What the user types is normalized before comparing: uppercase, everything outside the alphabet removed.
- The client polls `POST /connect/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`; the answers are `authorization_pending`, `slow_down` (and the interval grows by 5 seconds), `access_denied`, `expired_token`, or the tokens.
- `/connect/verify` belongs behind the application's rate limiting: a user code is short so a person can type it.

## Token exchange

`grant_type=urn:ietf:params:oauth:grant-type:token-exchange` (RFC 8693), for a confidential client the application allows, so a service can call another on the user's behalf.

- `subject_token` is an access token this provider issued (`subject_token_type` `urn:ietf:params:oauth:token-type:access_token`), still valid; `actor_token` is optional.
- `resource` or `audience` says the target; `scope` may only narrow the subject token's scopes.
- The new access token keeps the subject's `sub` and gets `client_id` of the requesting client and an `act` claim: `{"client_id": "<requesting client>"}`, plus `"sub"` of the actor token when there is one. An `act` already in the subject token is nested inside the new one, so the chain is kept.
- The answer has `issued_token_type` `urn:ietf:params:oauth:token-type:access_token` and never a refresh token. Impersonation (a token without `act`) is not offered.

## DPoP

A client may bind its tokens to a key it holds (RFC 9449), so a stolen token is useless without the key.

- The **proof** is a JWT with `typ` `dpop+jwt`, `alg` ES256 and the public key in `jwk`, and the claims `jti`, `htm` (the request's method), `htu` (the request's URL without query and fragment), `iat`, and `ath` when it goes with an access token (`BASE64URL(SHA-256(access token))`). A proof is accepted within 60 seconds of `iat` either way, and its `jti` only once in that window.
- A token request with a valid `DPoP` header gets a token with `"cnf": {"jkt": "<thumbprint>"}`, the RFC 7638 SHA-256 thumbprint of the proof's key, and `token_type` `DPoP`. A client may be registered with `dpop_bound_access_tokens: true`, and then a request without a proof fails.
- The provider may require a server nonce (`use_dpop_nonce`); not by default.
- A **resource server** that receives `Authorization: DPoP <token>` checks the proof as above, with `ath`, and that its key's thumbprint equals `cnf.jkt`. A token with `cnf.jkt` sent as `Bearer` is refused.

## Mutual TLS

- **Client authentication** (RFC 8705, section 2): `tls_client_auth` matches the certificate's subject (`tls_client_auth_subject_dn`, an RFC 4514 string compared attribute by attribute, or a SAN member the client registered); `self_signed_tls_client_auth` matches the certificate against the client's registered `jwks`.
- **Certificate-bound tokens**: a token issued over mutual TLS gets `"cnf": {"x5t#S256": "<BASE64URL(SHA-256(DER certificate))>"}`; a resource server checks it against the certificate of the connection.
- Behind a reverse proxy, the certificate comes in the `Client-Cert` header (RFC 9440): the DER certificate as a structured-field byte sequence, `:<base64>:`. The application turns this on only when the proxy strips the header from client requests.

## Introspection and revocation

- `POST /connect/introspect` (RFC 7662), for authenticated confidential clients. An active token answers `{"active": true, ...}` with its claims (`scope`, `client_id`, `sub`, `aud`, `iss`, `exp`, `iat`, `jti`, `cnf`, `token_type`); anything else — expired, revoked, unknown, another client's refresh token — answers only `{"active": false}`.
- `POST /connect/revoke` (RFC 7009), with `token` and the optional `token_type_hint`. Revoking a refresh token revokes its family. Revoking an access token puts its `jti` on the issuer's revocation list (see [tokens](tokens.md): other services notice when it expires). The answer is `200` even for an unknown token.

## Consent

- Consent is remembered per user and client, as the set of scopes the user granted. A request whose scopes are all granted already skips the consent screen; one that asks for more shows only what is new.
- `prompt=consent` always shows it; a first-party client never does.
- The user can revoke a client's consent; that revokes the client's refresh tokens for that user.

## Interactions: login and consent screens

The provider has no screens of its own (as with [passkeys](passkeys.md) and [TOTP](totp.md)). When an authorization or a device code needs the user, the provider creates an **interaction** and redirects the browser to the application's login or consent page with `?interaction={id}`. The application's frontend talks to it as JSON, under `/connect/interactions/{id}`:

| Request | What it does |
|---|---|
| `GET /connect/interactions/{id}` | the interaction: `{"id", "prompt": "login" \| "consent", "client": {"client_id", "client_name", "client_uri", "logo_uri"}, "scopes": [{"name", "description"}], "newScopes": ["…"], "resources": ["…"]}` |
| `POST /connect/interactions/{id}/login` | binds the **signed-in user** (the application's own access token: password, passkey, TOTP, whatever it uses) to the interaction; `auth_time` and `amr` come from that token |
| `POST /connect/interactions/{id}/consent` | `{"scopes": ["…"]}`: the scopes granted, a subset of the requested ones |
| `POST /connect/interactions/{id}/abort` | the user refused; the client gets `access_denied` |

Each `POST` answers `{"redirectTo": "<url>"}`: where the browser goes next (the consent page, or back to the provider to finish). The interaction's id is 32 lowercase hex characters and is bound to the browser by a cookie the provider sets, so an id leaked from one browser does not work in another. Errors here are [Problem Details](http-responses.md):

| Code | Status | When |
|---|---|---|
| `Tars.IdentityProvider.InteractionNotFound` | 404 | unknown or expired interaction, or another browser's |
| `Tars.IdentityProvider.LoginRequired` | 401 | `login` without a signed-in user |
| `Tars.IdentityProvider.InvalidScopes` | 400 | consent with a scope that was not requested |

## Errors on the protocol endpoints

The authorization, token, PAR, device, introspection, revocation and registration endpoints answer errors the way their RFCs say, `{"error": "...", "error_description": "..."}` (RFC 6749, section 5.2; RFC 7591, section 3.2.2), not Problem Details: every OAuth client library expects that shape. This is the one deviation from [D6](README.md#decisions), limited to those endpoints. `invalid_client` on the token endpoint answers `401` with `WWW-Authenticate` when the client used HTTP Basic.

## Resource servers

A service that accepts these tokens (an MCP server among them) publishes **protected resource metadata** (RFC 9728) at `/.well-known/oauth-protected-resource` plus the resource's path (`https://api.example/mcp` → `https://api.example/.well-known/oauth-protected-resource/mcp`):

```json
{
  "resource": "https://api.example/mcp",
  "authorization_servers": ["https://id.example"],
  "scopes_supported": ["mcp"],
  "bearer_methods_supported": ["header"],
  "dpop_signing_alg_values_supported": ["ES256"]
}
```

A request without a valid token answers `401` with `WWW-Authenticate: Bearer resource_metadata="<that URL>"` (and `error="invalid_token"` when a token was sent; `error="insufficient_scope", scope="<needed>"` with `403`), so a client that knows only the resource URL finds the authorization server. The token is verified as [tokens](tokens.md) says, with the resource URL as the audience, plus DPoP or mutual TLS when `cnf` says so.

## Customizing

Endpoint paths, lifetimes, which grants and features are on, whether registration needs an initial access token, the device user code alphabet and length, the DPoP nonce and the scope catalog are configuration. The defaults are above.

Vectors: [`conformance/identity-provider.json`](conformance/identity-provider.json): PKCE challenges, redirect URI matching, Client ID Metadata Document URLs, device user codes, DPoP proofs and thumbprints, certificate thumbprints, protected resource metadata URLs.
