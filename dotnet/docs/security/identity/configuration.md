# Security / Identity — Configuration

## Configuration section

All options live under:

```json
"Tars": {
  "Security": {
    "Identity": { ... }
  }
}
```

Registering the options in DI:

```csharp
// Core options (JWT, refresh, revocation, magic link, limits)
builder.AddTarsIdentityOptions();

// ASP.NET Core options (cookies, endpoints, API key, delivery)
builder.AddTarsIdentityAspNetCoreOptions();
```

---

## Core options

### `Jwt`

Access tokens follow the [token spec](../../../../spec/tokens.md): RFC 9068 (`typ: at+jwt`, with
`client_id`), signed with **ES256** by default.

```json
"Jwt": {
  "Issuer": "https://id.example.com",
  "Audience": "my-api",
  "ClientId": "my-web",
  "Keys": [
    { "KeyId": "2026-12", "PrivateKeyPem": "-----BEGIN EC PRIVATE KEY-----\n...\n-----END EC PRIVATE KEY-----" }
  ],
  "AccessTokenLifetime": "00:15:00",
  "ClockSkew": "00:01:00"
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `Algorithm` | string | `ES256` | `ES256` or `HS256`. Any other value stops the host at startup. |
| `Keys` | list | — | ES256 keys (P-256, PEM). **Exactly one** has a `PrivateKeyPem` and signs; the others have only a `PublicKeyPem` and are still accepted and published. Each needs a unique `KeyId`, written as the token's `kid`. |
| `SigningKey` | string | — | HS256 only: the shared secret, at least 32 bytes in UTF-8. |
| `Authority` | string | — | A service that only verifies: the issuer URL. The JWT bearer handler reads its discovery document and JWKS, so no key is configured here. |
| `Issuer` | string | `tars` | The `iss` claim. Must be an absolute URL to serve discovery. |
| `Audience` | string | `tars` | The `aud` claim. |
| `ClientId` | string | `tars` | The `client_id` claim (RFC 9068). |
| `AccessTokenLifetime` | TimeSpan | `00:15:00` | Access token lifetime. |
| `ClockSkew` | TimeSpan | `00:01:00` | Expiration tolerance margin. |

Without a usable key the host stops at startup and says what to configure. Generate a key with:

```bash
openssl ecparam -name prime256v1 -genkey -noout
```

**HS256** stays available for one service that issues and verifies its own tokens:
`"Algorithm": "HS256", "SigningKey": "..."`. It cannot serve discovery, since whoever verifies could
also issue.

**Discovery.** `app.MapTarsIdentityDiscoveryEndpoints()` serves `{Issuer}/.well-known/openid-configuration`
and `{Issuer}/.well-known/jwks.json`, under the issuer URL's path. It throws at startup with HS256 or an
issuer that is not an absolute URL.

**Rotation.** Add the new key with only its `PublicKeyPem`, wait for verifiers' caches to refresh, then
move the `PrivateKeyPem` to it and leave the old key with only its `PublicKeyPem` until the last token it
signed has expired. A verifier meeting an unknown `kid` refetches the JWKS.

---|---|---|---|
| `SigningKey` | string | — | **Required.** HMAC-SHA256 key, at least 32 bytes in UTF-8. A shorter key stops the host at startup. |
| `Issuer` | string | — | The JWT `iss` claim. |
| `Audience` | string | — | The JWT `aud` claim. |
| `AccessTokenLifetime` | TimeSpan | `00:15:00` | Access token lifetime. |
| `ClockSkew` | TimeSpan | `00:05:00` | Expiration tolerance margin. |

---

### `RefreshToken`

```json
"RefreshToken": {
  "Enabled": true,
  "Lifetime": "7.00:00:00",
  "RotationEnabled": true,
  "ReuseDetectionEnabled": true
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `Enabled` | bool | `false` | Enables refresh token issuance. |
| `Lifetime` | TimeSpan | `7.00:00:00` | Refresh token lifetime. |
| `RotationEnabled` | bool | `true` | Invalidates the consumed token and issues a new one on each use. |
| `ReuseDetectionEnabled` | bool | `true` | If an already-consumed token is reused, revokes all of the user's tokens. |

---

### `TokenDelivery`

```json
"TokenDelivery": {
  "Mode": "Hybrid"
}
```

Available modes:

| Mode | Behavior |
|---|---|
| `HeaderOnly` | Tokens delivered in the `Authorization` and `X-Refresh-Token` headers. |
| `CookieOnly` | Tokens delivered in HttpOnly cookies. |
| `BodyOnly` | Tokens delivered in the JSON body. |
| `Hybrid` | Decides automatically based on the `X-Client-Type` header or the presence of Authorization/cookie. |

---

### `Revocation`

```json
"Revocation": {
  "SignOutMode": "Stateful",
  "Strategy": "JtiBlacklist",
  "StatefulRevocationEnabled": true
}
```

| Field | Type | Description |
|---|---|---|
| `SignOutMode` | `Stateless` \| `Stateful` | `Stateless` revokes only the refresh token. `Stateful` also revokes the JWT. |
| `Strategy` | `JtiBlacklist` \| `SessionVersion` | `JtiBlacklist` blacklists the JTI; `SessionVersion` increments `sv` in the store. |
| `StatefulRevocationEnabled` | bool | Enables stateful revocation. |

---

### `MagicLink`

```json
"MagicLink": {
  "TokenLifetime": "00:15:00"
}
```

---

### `InputLimits`

Protection against DoS on the authentication inputs:

```json
"InputLimits": {
  "MaxUsernameLength": 256,
  "MaxPasswordLength": 1024,
  "MaxMagicLinkTargetLength": 512,
  "MaxReturnUrlLength": 2048,
  "MaxApiKeyLength": 512
}
```

---

## ASP.NET Core options

### `Jwt`

```json
"Jwt": {
  "RequireHttpsMetadata": true
}
```

Disable it in development: `"RequireHttpsMetadata": false`.

---

### `Cookie`

```json
"Cookie": {
  "AccessTokenCookieName": "tars.at",
  "RefreshTokenCookieName": "tars.rt",
  "Path": "/",
  "RefreshTokenCookiePath": "/identity",
  "SameSite": 1,
  "HttpOnly": true,
  "SecurePolicy": true
}
```

`SameSite`: `0` = None, `1` = Lax, `2` = Strict, `-1` = Unspecified.

`RefreshTokenCookiePath` is optional (default: same as `Path`). Pointing it at the identity base path keeps
the refresh token out of every other request; the refresh and sign-out endpoints still receive it. The
refresh cookie expires with `Tars:Security:Identity:RefreshToken:Lifetime`.

---

### `RefreshToken`

```json
"RefreshToken": {
  "RefreshTokenHeaderName": "X-Refresh-Token"
}
```

---

### `TokenDelivery`

```json
"TokenDelivery": {
  "HybridClientTypeHeader": "X-Client-Type",
  "HybridCookieClientTypeValue": "web",
  "HybridHeaderClientTypeValue": "api"
}
```

When `Mode = Hybrid`, the server inspects the `X-Client-Type` header:
- `web` → deliver via cookie
- `api` → deliver via header

---

### `ApiKey`

```json
"ApiKey": {
  "HeaderName": "X-Api-Key",
  "QueryParameterName": null
}
```

Leave `QueryParameterName` unset unless a client cannot send headers: a key in the URL ends up in access
logs, browser history and `Referer` headers.

---

### `Endpoints`

```json
"Endpoints": {
  "BasePath": "/identity",
  "SignInPasswordPath": "sign-in/password",
  "RequestMagicLinkPath": "sign-in/magic-link/request",
  "ConsumeMagicLinkPath": "sign-in/magic-link/consume",
  "SignInApiKeyPath": "sign-in/api-key",
  "RefreshPath": "refresh",
  "SignOutPath": "sign-out",
  "OAuthChallengePath": "sign-in/oauth/{provider}",
  "OAuthCallbackPath": "/identity/callback/oauth",
  "AllowedReturnUrlOrigins": [ "https://app.example.com" ]
}
```

`returnUrl` (magic link request and OAuth challenge) accepts a local path such as `/dashboard`, or an
absolute URL whose origin is in `AllowedReturnUrlOrigins` (empty by default). Anything else returns 400, so
the endpoints cannot be used as an open redirect.

---

### `MagicLink`

```json
"MagicLink": {
  "BaseUrl": "https://my-app.example/sign-in/magic-link",
  "TokenQueryParameter": "token"
}
```

The link sent to the user will be: `https://my-app.example/sign-in/magic-link?token=<token>`.

---

### `ProtectedResource`

The service as an OAuth protected resource (RFC 9728), for clients that know only its URL, such as an MCP
client. Off while `Resource` is empty.

```json
"ProtectedResource": {
  "Resource": "https://api.example/mcp",
  "AuthorizationServers": [ "https://id.example/" ],
  "Scopes": [ "notes:read" ]
}
```

With it set, the JWT bearer scheme:

- also accepts tokens whose `aud` is `Resource`;
- answers a request without a valid token `401` with
  `WWW-Authenticate: Bearer resource_metadata="https://api.example/.well-known/oauth-protected-resource/mcp"`
  (plus `error="invalid_token"` when a token was sent).

Whether or not it is set, a token with `cnf` (spec/identity-provider.md) is accepted only with its key:
`cnf.jkt` needs `Authorization: DPoP <token>` and a fresh `DPoP` proof with `ath`, and `cnf.x5t#S256` needs the
connection's client certificate. Checking a DPoP proof needs a `TimeProvider` and an `IDpopReplayStore`
(`AddTarsIdentityInMemoryDpopReplayStore`, one instance; several need a shared store). Behind a proxy, forward
the scheme and host, since the proof's `htu` is compared with the request's URL.

```csharp
builder.AddTarsIdentityAspNetCoreOptions();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddTarsIdentityInMemoryDpopReplayStore();
builder.Services.AddTarsIdentityJwtBearerOptionsConfiguration();
builder.Services.AddAuthentication().AddJwtBearer(o => o.ConfigureTarsIdentityProblemResponses());

app.MapTarsProtectedResourceMetadata();   // /.well-known/oauth-protected-resource/mcp
```

---

## Complete `appsettings` examples

### Scenario 1 — JWT + password + refresh (header)

```json
{
  "Tars": {
    "Security": {
      "Identity": {
        "Jwt": {
          "Algorithm": "HS256",
          "SigningKey": "secret-key-of-at-least-32-chars!!",
          "Issuer": "my-api",
          "Audience": "my-api",
          "AccessTokenLifetime": "00:15:00",
          "ClockSkew": "00:01:00"
        },
        "RefreshToken": {
          "Enabled": true,
          "Lifetime": "7.00:00:00",
          "RotationEnabled": true,
          "ReuseDetectionEnabled": true,
          "RefreshTokenHeaderName": "X-Refresh-Token"
        },
        "TokenDelivery": {
          "Mode": "HeaderOnly"
        },
        "Jwt": {
          "RequireHttpsMetadata": false
        }
      }
    }
  }
}
```

---

### Scenario 2 — JWT + cookie (browser-only SPA)

```json
{
  "Tars": {
    "Security": {
      "Identity": {
        "Jwt": {
          "Algorithm": "HS256",
          "SigningKey": "secret-key-of-at-least-32-chars!!",
          "Issuer": "my-app",
          "Audience": "my-app",
          "AccessTokenLifetime": "00:15:00"
        },
        "RefreshToken": {
          "Enabled": true,
          "Lifetime": "7.00:00:00",
          "RotationEnabled": true,
          "ReuseDetectionEnabled": true
        },
        "TokenDelivery": {
          "Mode": "CookieOnly"
        },
        "Cookie": {
          "AccessTokenCookieName": "app.at",
          "RefreshTokenCookieName": "app.rt",
          "Path": "/",
          "SameSite": 1,
          "HttpOnly": true,
          "SecurePolicy": true
        },
        "Revocation": {
          "SignOutMode": "Stateful",
          "Strategy": "JtiBlacklist",
          "StatefulRevocationEnabled": true
        }
      }
    }
  }
}
```

---

### Scenario 3 — Hybrid (SPA + mobile API)

```json
{
  "Tars": {
    "Security": {
      "Identity": {
        "Jwt": {
          "Algorithm": "HS256",
          "SigningKey": "secret-key-of-at-least-32-chars!!",
          "Issuer": "my-app",
          "Audience": "my-app",
          "AccessTokenLifetime": "00:15:00"
        },
        "RefreshToken": {
          "Enabled": true,
          "Lifetime": "30.00:00:00",
          "RotationEnabled": true,
          "ReuseDetectionEnabled": true
        },
        "TokenDelivery": {
          "Mode": "Hybrid",
          "HybridClientTypeHeader": "X-Client-Type",
          "HybridCookieClientTypeValue": "web",
          "HybridHeaderClientTypeValue": "api"
        },
        "Cookie": {
          "AccessTokenCookieName": "app.at",
          "RefreshTokenCookieName": "app.rt",
          "SameSite": 1,
          "HttpOnly": true,
          "SecurePolicy": true
        },
        "RefreshToken": {
          "RefreshTokenHeaderName": "X-Refresh-Token"
        }
      }
    }
  }
}
```

---

### Scenario 4 — Magic link + OAuth

```json
{
  "Tars": {
    "Security": {
      "Identity": {
        "Jwt": {
          "Algorithm": "HS256",
          "SigningKey": "secret-key-of-at-least-32-chars!!",
          "Issuer": "my-app",
          "Audience": "my-app",
          "AccessTokenLifetime": "00:30:00"
        },
        "RefreshToken": {
          "Enabled": true,
          "Lifetime": "7.00:00:00",
          "RotationEnabled": true,
          "ReuseDetectionEnabled": true
        },
        "MagicLink": {
          "TokenLifetime": "00:15:00",
          "BaseUrl": "https://my-app.com/auth/magic",
          "TokenQueryParameter": "token"
        },
        "TokenDelivery": {
          "Mode": "CookieOnly"
        }
      }
    }
  }
}
```

---

### Scenario 5 — Revocation by Session Version

Useful when you want to invalidate all of a user's tokens without keeping a growing blacklist of JTIs:

```json
{
  "Tars": {
    "Security": {
      "Identity": {
        "Jwt": {
          "Algorithm": "HS256",
          "SigningKey": "secret-key-of-at-least-32-chars!!",
          "Issuer": "my-app",
          "Audience": "my-app",
          "AccessTokenLifetime": "00:05:00"
        },
        "Revocation": {
          "SignOutMode": "Stateful",
          "Strategy": "SessionVersion",
          "StatefulRevocationEnabled": true
        }
      }
    }
  }
}
```

With `Strategy = SessionVersion`, the JWT includes an `sv` (session version) claim. On sign-out, the store increments the version. Tokens issued before the sign-out have a lower `sv` and are rejected during validation.
