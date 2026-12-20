# Identity

```go
issuer, err := identity.NewIssuer(identity.IssuerOptions{
    Issuer: "https://auth.example.com", Audience: []string{"orders-api"},
    Keys: []identity.SigningKey{{KID: "2026-12", PrivateKeyPEM: os.Getenv("SIGNING_KEY")}},
})
store := &identity.MemoryStore{} // or the application's RefreshStore and RevocationStore
endpoints := &identity.Endpoints{
    Issuer:     issuer,
    Refresh:    &identity.RefreshTokens{Store: store},
    Password:   checkPassword, // func(ctx, username, password) (*identity.AuthenticationResult, error)
    Revocation: store,
}
auth := identity.RevocationCheck(verifier.Bearer(""), store)
mux.Handle("/", usercontext.Middleware(auth, web.Options{}.WriteError)(endpoints.Handler()))
```

Access tokens as spec/tokens.md says: `typ: at+jwt`, ES256 with the key id, `iss`, `aud`, `sub`, `client_id`, `jti`,
`iat`, `nbf`, `exp` (15 minutes), `sv` when sessions are versioned. ES256 publishes `/.well-known/openid-configuration`
and `/.well-known/jwks.json` under the issuer's path, so `usercontext` verifiers in any language find the keys; keys
without a private key are published for rotation. HS256 (`Secret`, 32 bytes or more) is for one service and has no
discovery.

Routes under `/identity`: `sign-in/password`, `sign-in/api-key`, `sign-in/magic-link/request` and `.../consume`,
`refresh`, `sign-out`, each when its resolver is set. Tokens go in headers (`Authorization`, `X-Refresh-Token`), in
HttpOnly cookies (`tars.at`, `tars.rt`), in the body, or `Hybrid` by client. Refresh tokens are `{id}:{secret}`,
stored as the uppercase SHA-256 of the secret, rotated on each use; a used token coming back revokes every token of
its subject. Sign-out revokes the refresh token, the access token's `jti`, and with `RevokeSessions` every earlier
session.
