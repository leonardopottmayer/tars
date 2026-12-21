# Security: tokens, user context, permissions, protected data, TOTP

## Tokens (`tars-identity`)

```rust
use tars_identity::*;

// Issuer
let issuer = TokenIssuer::new("https://auth.example.com", SigningKey::es256_from_pem("key-1", &pem)?);
let token = issuer.issue(&TokenRequest {
    subject: user_id, client_id: "web".into(), audience: vec!["orders-api".into()], ..Default::default()
});
let app = Router::new().merge(discovery_router(&issuer));   // /.well-known/openid-configuration and jwks.json

// Verifier (any other service)
let verifier = TokenVerifier::discovery(VerifierOptions::new("https://auth.example.com", "orders-api"));
let claims = verifier.verify(&token).await?;
```

- ES256 by default, `typ: at+jwt`, `jti` of 32 lowercase hex characters, `nbf` = `iat`, 15 minutes by default.
- The verifier checks the algorithm list (never `none`), `typ`, the signature, `iss`, `aud` (string or array),
  `exp`/`nbf` with 60 s skew, and `sub`, `client_id`, `jti`, `iat`, `exp`.
- `KeySource::Discovery` reads the issuer's discovery document and JWKS, caches them, and refetches once (at most every
  30 s) for an unknown `kid`. `KeySource::Static(jwks)` and `KeySource::Secret` (HS256, single service) also exist.

## Sign-in (`tars-identity`, `tars-identity-endpoints`)

```rust
let revocations: Arc<dyn RevocationStore> = Arc::new(MyRevocationStore::new(pool.clone()));
let mut identity = IdentityEndpoints::new(issuer.clone(), vec!["orders-api".into()], "web");
identity.refresh = Some(RefreshTokens::new(MyRefreshTokenStore::new(pool.clone())));
identity.password = Some(Arc::new(move |(username, password)| Box::pin(check_password(username, password))));
identity.revocation = Some(revocations.clone());
identity.delivery.mode = DeliveryMode::Hybrid;

let app = Router::new()
    .nest("/identity", identity.router())          // sign-in/password, refresh, sign-out...
    .merge(discovery_router(&issuer))
    .layer(UserContextLayer::new(verifier).cookie("tars.at").revocation(revocations));
```

- The paths and bodies of .NET's `MapTarsIdentityEndpoints`: `sign-in/password` (`{ username, password }`),
  `sign-in/api-key` (`X-Api-Key`), `sign-in/magic-link/request` (`{ target, returnUrl? }`) and `.../consume`
  (`{ token }`), `refresh` and `sign-out`; each flow only when configured. A flow answers `None` to refuse (401
  "Authentication failed.").
- Tokens go out in headers (`Authorization`, `X-Refresh-Token`), HttpOnly cookies (`tars.at`, `tars.rt`), the body
  (`access_token`, `refresh_token`, `expires_at`), or `Hybrid`: cookies for `X-Client-Type: web`, headers otherwise.
- `RefreshTokens` rotates on every use and, when a spent token comes back, revokes all of its owner's tokens.
  `MagicLinks` are single use; both keep only hashes. Implement `RefreshTokenStore`, `MagicLinkStore` and
  `RevocationStore` over your database; the `Memory*` ones are for one instance.
- Sign-out revokes the refresh token and the access token's `jti`; with `end_all_sessions`, it raises the session
  version so every older `sv` stops working. Rate-limit these paths (`tars-rate-limiting`).

## User context (`tars-user-context`)

```rust
let app = Router::new()
    .route("/me", get(|CurrentUser(user): CurrentUser| async move { user.id }))
    .layer(UserContextLayer::new(verifier).cookie("tars.at"))
    .layer(TarsHttpLayer::default());
```

`CurrentUser` rejects an anonymous request with 401 `Tars.Unauthorized`; `Option<CurrentUser>` doesn't. A token that is
sent and refused answers 401 with `WWW-Authenticate: Bearer error="invalid_token"`; an issuer that can't be reached is a
500. `current_user()` reads the user anywhere below the layer.

## Permissions (`tars-authorization`)

`is_permission_key`, `covers(pattern, key)` and `Grants { roles, allow, deny }.is_granted(key)` are spec/permissions.md.
An `Authorizer` over a `GrantStore` (yours; `MemoryGrantStore` for tests) checks a subject per request:

```rust
authorizer.require(&user.id, "orders.items.delete").await?;   // 403 Tars.PermissionDenied
```

## Protected data (`tars-data-protection`)

```rust
let protector = SecretProtector::new([("v1", key_v1), ("v2", key_v2)], "v2")?;
let stored = protector.protect(secret, "integrations.credentials.42");
let secret = protector.unprotect(&stored, "integrations.credentials.42")?;
```

AES-256-GCM, `{version}.{base64(nonce ‖ ciphertext ‖ tag)}`, the context as AAD: values move between .NET, Node and
Rust.

## TOTP (`tars-totp`)

Functions for the contract (`code_at`, `verify`, `enrollment_uri`, `hash_recovery_code`) and a `Totp` service over a
`TotpStore` (atomic step recording and recovery code consumption; `MemoryTotpStore` for tests):

```rust
let totp = Totp::new(store, protector, "Pandora");
let Enrollment { secret, uri } = totp.begin(&user_id, &email).await?;   // show the QR code of `uri`
let recovery_codes = totp.confirm(&user_id, &code).await?;           // show once
totp.verify(&user_id, &code_or_recovery_code).await?;                // 401 Tars.Totp.InvalidCode
```

## Composition

| Build | Needs |
|---|---|
| `IdentityEndpoints::new(issuer, audience, client_id)`, then `.router()` | its flows' closures and stores; `UserContextLayer` in front |
| `UserContextLayer::revocation(store)` | a `RevocationStore`, the one sign-out writes |
| `TokenIssuer::new(issuer_url, SigningKey)` | the issuer URL, a P-256 PKCS#8 key (or an HS256 secret) |
| `TokenVerifier::discovery(VerifierOptions)` / `::new(options, KeySource)` | issuer URL and audience |
| `UserContextLayer::new(verifier)` | a `TokenVerifier`; inside `TarsHttpLayer` |
| `Authorizer::new(Arc<dyn GrantStore>)` | your grant store |
| `SecretProtector::new(keys, active)` | base64 32-byte keys by version |
| `Totp::new(Arc<dyn TotpStore>, SecretProtector, issuer)` | a store, a protector, the app name |
