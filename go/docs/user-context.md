# User context

```go
verifier := usercontext.NewVerifier(usercontext.Options{Issuer: "https://id.example", Audience: []string{"orders-api"}})
handler := usercontext.Middleware(verifier.Bearer("tars.at"), webOptions.WriteError)(app)

u, err := usercontext.Require(ctx) // 401 Tars.Unauthorized when anonymous
u := usercontext.From(ctx)         // nil when anonymous
```

The verifier checks what spec/tokens.md says: signature with a key from the issuer's JWKS (discovered from
`{issuer}/.well-known/openid-configuration`, cached, refetched once for an unknown `kid`), `typ: at+jwt`, `iss`, `aud`,
`nbf` and `exp` with 60 s of skew, and the claims `sub`, `client_id`, `jti`, `iat`, `exp`. `ES256` by default; `HS256`
with `Secret` for a single service that issues its own tokens. `none` is always refused.

A refused token answers 401 with `WWW-Authenticate: Bearer error="invalid_token"`; an anonymous request goes through.
`Bearer("cookie-name")` also reads the token from a cookie when there is no `Authorization` header.
`StaticKeySet` takes a fixed JWKS; `FromClaims` builds a user from claims another library verified.
