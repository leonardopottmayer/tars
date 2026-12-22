# Identity provider

`tars-identity-provider` holds the rules of [spec/identity-provider.md](../../spec/identity-provider.md) that every
implementation checks the same way, and what a resource server publishes so a client (an MCP client among them) finds
its authorization server.

| Item | What it does |
|---|---|
| `pkce::{is_valid_verifier, challenge, verify}` | S256 only; constant-time compare |
| `redirect_uris::{matches, is_registrable}` | exact match; any port on loopback IP literals |
| `client_id_metadata_urls::is_valid` | which `https://` client ids name an acceptable metadata document |
| `device_user_codes::{generate, display, normalize}` | `XXXX-XXXX`, no vowels |
| `verify_dpop_proof(proof, &DpopRequest)` | RFC 9449 proof → `jkt` and `jti` (the `jti` replay check is yours) |
| `client_certificates::{thumbprint, from_header, subject_matches}` | `x5t#S256`, RFC 9440 `Client-Cert`, RFC 4514 subjects |
| `metadata_urls::{authorization_server, openid_configuration, protected_resource}` | the well-known URLs |
| `ProtectedResource { resource, authorization_servers, scopes_supported }` | RFC 9728 metadata, its router and the `WWW-Authenticate` challenge |

```rust
let mcp = ProtectedResource {
    resource: "https://api.example/mcp".into(),
    authorization_servers: vec!["https://id.example".into()],
    scopes_supported: vec!["mcp".into()],
};
let app = Router::new().merge(mcp.router()); // GET /.well-known/oauth-protected-resource/mcp
// Without a valid token: 401 with WWW-Authenticate: mcp.challenge(Some("invalid_token"), None)
```

The authorization server itself (the endpoints, flows and stores) is not ported: see DECISIONS 30. Tokens are
verified with `tars-identity`'s `TokenVerifier`, the audience being the resource URL.
