# Tokens (v1, draft)

What an access token carries and how a service that didn't issue it verifies it, so one login is accepted by every service of the system, whatever its language. The token follows RFC 9068 (JWT profile for OAuth 2.0 access tokens); the keys are discovered with OpenID Connect Discovery.

## Format

The access token is a JWT (RFC 7519) signed with JWS (RFC 7515). Services read it from `Authorization: Bearer <token>` (see [headers](headers.md) for the other ways a token can travel).

JOSE header:

| Member | Value |
|---|---|
| `typ` | `at+jwt` (RFC 9068), so an access token can't be mistaken for an ID token or any other JWT |
| `alg` | the signing algorithm; `ES256` by default |
| `kid` | the id of the key that signed it, as published in the JWKS |

## Claims

| Claim | Type | Required | Meaning |
|---|---|---|---|
| `iss` | string | yes | the issuer URL; also where discovery starts |
| `aud` | string or array | yes | who the token is for; a verifier rejects a token whose audience isn't its own |
| `sub` | string | yes | the subject (user) id; the key for permissions and the current user |
| `client_id` | string | yes | the client the token was issued to (RFC 9068), like `pandora-web` |
| `jti` | string | yes | the token id, 32 lowercase hex characters |
| `iat`, `nbf`, `exp` | number | yes (`nbf` optional) | issued at, not before, expires at, in seconds since the epoch |
| `scope` | string | no | space-separated OAuth scopes, when the client asked for scopes |
| `auth_time`, `amr`, `acr` | | no | when and how the user authenticated (`amr`: `pwd`, `otp`, `hwk` for passkeys, …) |
| `sv` | number | no | session version; raising it on the server invalidates every token issued before |
| `tenant_key` | string | no | the tenant, in multitenant applications |

An application may add its own claims. It must not reuse the names above with another meaning, and the permission grants are **not** in the token: every service resolves them from the subject (see [permissions](permissions.md)), so a change of role takes effect without a new login.

## Signing keys and discovery

- The issuer signs with a private key and publishes the public keys as a JWK Set (RFC 7517).
- The issuer serves OpenID Connect Discovery at `{iss}/.well-known/openid-configuration`, with at least `issuer` and `jwks_uri`, plus the endpoints it actually offers. A verifier needs only the issuer URL: it reads the discovery document, fetches the JWKS and caches it.
- A verifier that meets an unknown `kid` refetches the JWKS once (rate-limited) before rejecting the token, so a new key is picked up without a restart.
- **Rotation**: publish the new key, wait for verifiers' caches to expire, start signing with it, and keep the old public key published until the last token it signed has expired.

## Algorithms and post-quantum readiness

- Default: `ES256` (ECDSA P-256 with SHA-256).
- Verifiers accept a configured list of algorithms and reject everything else, `none` always.
- `HS256` with a shared secret stays available for an application with a single service that issues and verifies its own tokens. It can't be used with discovery: whoever can verify could also issue.
- **ML-DSA** (FIPS 204) is added when its JOSE algorithm identifiers are standardized and the JWT libraries of every implementation support it. Migrating is a rotation: publish an ML-DSA key, sign with it, retire the ES256 key. Expect larger tokens (an ML-DSA-65 signature is 3,309 bytes), which matters for cookie transport.

## Lifetime and revocation

Verifying services check the signature, `typ`, `iss`, `aud`, `nbf` and `exp`, with at most 60 seconds of clock skew. Revocation (`jti` lists, `sv`) is checked by the issuer when a token is refreshed; other services rely on a short access token lifetime, so a revoked session stops working when its access token expires.

## Customizing

Algorithm, audience, lifetime, claim names of the application's own claims and the discovery path can all be configured; the defaults above are what Tars does when nothing is.
