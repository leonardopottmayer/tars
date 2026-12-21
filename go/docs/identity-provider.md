# Identity provider

`identityprovider.Provider` is the OAuth 2.1 authorization server and OpenID Connect provider of
spec/identity-provider.md: discovery (both well-known paths), the JWK Set, authorization code with PKCE (S256 only),
pushed authorization requests, refresh tokens rotated with reuse detection, client credentials, the device flow,
token exchange, introspection, revocation, UserInfo, dynamic registration, Client ID Metadata Documents, DPoP and
mutual TLS (client authentication and certificate-bound tokens), and the interactions API the application's login and
consent pages use. It has no screens of its own.

```go
tokens, _ := identity.NewIssuer(identity.IssuerOptions{Issuer: "https://id.example", Audience: []string{"tars"}, Keys: keys})
idp, err := identityprovider.NewProvider(identityprovider.Options{
    Issuer:       "https://id.example",          // no path
    Tokens:       tokens,                        // the ES256 key of spec/tokens.md: tokens and JWK Set
    Store:        cache,                         // *caching.Cache (memory, Redis) or a database adapter
    LoginURL:     "https://app.example/login",   // ?interaction={id}
    ConsentURL:   "https://app.example/consent",
    DeviceURL:    "https://app.example/device",
    Authenticate: verifier.Bearer(""),           // who is signed in to the application, at .../login
    FindAccount:  accounts.Claims,               // name, email, ... for UserInfo
    Clients:      []identityprovider.Client{{ID: "web", RedirectURIs: []string{"https://app.example/cb"}, FirstParty: true}},
    Scopes:       []identityprovider.Scope{{Name: "notes:read", Description: "Read your notes"}},
    Resources:    []identityprovider.Resource{{URI: "https://api.example/mcp", Scopes: []string{"mcp"}}},
})
mux.Handle("/", idp) // /.well-known/..., /connect/...
```

The `Store` is a port of four methods (`Get`, `Set`, `SetIfAbsent`, `Delete`, JSON values); `*caching.Cache`
implements it, so the memory and Redis backends work as they are. `SetIfAbsent` must be atomic: it makes codes,
refresh tokens, PAR references, client assertions and DPoP proofs work once. Registered clients are stored without a
TTL. `Revocations` (an `identity.RevocationStore`) receives the `jti` of revoked access tokens; `RevokeConsent` forgets
a user's consent to a client and stops its refresh tokens and UserInfo.

The login page calls `POST /connect/interactions/{id}/login` with the application's own access token;
`GET /connect/interactions/{id}` describes the request for the consent page; `.../consent` and `.../abort` answer it.
Each answers `{"redirectTo": ...}`. Interactions are bound to the browser by a cookie.

The example ([examples/identity-provider](../examples/identity-provider)) runs both providers and the interop test
against the .NET example (`TARS_DOTNET_IDENTITY_PROVIDER_EXAMPLE`, the path to its .dll): a token of each provider
verified by the other side, and a SAML response of each read by an SP of the other language (ITfoxtec on .NET).

## Rules

The checkable rules of spec/identity-provider.md and spec/saml.md, which a resource server needs too:

```go
identityprovider.VerifyPKCE(verifier, challenge)
identityprovider.RedirectURIMatches(registered, requested)      // exact; any port on loopback IP literals
identityprovider.IsValidClientIDMetadataURL(clientID)
identityprovider.NormalizeDeviceUserCode("bcdf-ghjk")         // "BCDFGHJK"

proof, err := identityprovider.VerifyDPoP(r.Header.Get("DPoP"), identityprovider.DPoPRequest{
    Method: r.Method, URL: "https://api.example/mcp", AccessToken: token,
})
// proof.JKT must be the token's cnf.jkt; proof.JTI is checked for replay by the caller.

cert := identityprovider.CertificateFromHeader(r.Header.Get(identityprovider.ClientCertHeader))
identityprovider.CertificateThumbprint(cert)                  // cnf x5t#S256
identityprovider.ProtectedResourceMetadataURL("https://api.example/mcp")
```

SAML: `saml.Inflate` reads an HTTP-Redirect `SAMLRequest`, `saml.ParseAuthnRequest` its fields, and
`saml.VerifyRedirectSignature(rawQuery, spCertificatePEM)` checks the signature over the query as sent (rsa-sha256 or
ecdsa-sha256; rsa-sha1 is refused).

## SAML identity provider

`saml.IdentityProvider` serves `/saml/metadata`, `/saml/sso` (HTTP-Redirect and HTTP-POST, and IdP-initiated with
`?sp=`) and `/saml/callback`. The sign-in runs through the OpenID Connect provider's authorization flow, so the login
page, the session and the interactions are the provider's; the code is read in place (`Provider.TakeCode`), never
exchanged. The assertion is always signed; the Response too with `SignResponse`.

```go
sps := []saml.ServiceProvider{{EntityID: "https://sp.example/saml", ACS: []saml.ACS{{URL: "https://sp.example/acs"}},
    Attributes: map[string]string{"email": "mail"}}}
// The SPs sign in as first-party clients of the provider:
providerOptions.Clients = append(providerOptions.Clients, saml.Clients(issuer, sps)...)

signer, _ := xmldsig.New(certificatePEM, keyPEM) // the XMLSigner adapter, over goxmldsig
idp, _ := saml.NewIdentityProvider(saml.IdentityProviderOptions{
    Provider: provider, Issuer: issuer, Store: cache, FindAccount: accounts.Claims,
    SigningCertificatePEM: certificatePEM, Signer: signer, ServiceProviders: sps,
})
mux.Handle("/saml/", idp)
```

XML signatures go through the `saml.XMLSigner` port (sign an element, verify a document); `saml/xmldsig` is the
adapter over `github.com/russellhaering/goxmldsig`, and another library or an HSM fits behind the same two methods.

## SCIM

`scim.ParseFilter`, `scim.CheckFilter`, `scim.Matches` and `scim.ApplyPatch` (all or nothing, 400 with a `scimType`)
are the rules; `scim.Handler` serves `/scim/v2` (Users, Groups, ServiceProviderConfig, ResourceTypes, Schemas) over the
application's stores:

```go
service := &scim.Service{Users: myUserStore, Groups: myGroupStore} // scim.Store[*scim.UserResource], ...
mux.Handle("/scim/v2/", &scim.Handler{Service: service, Authenticate: verifier.Bearer("")}) // needs the scim scope
```

A `scim.Store` answers a filter already checked: `scim.Matches` evaluates one in memory, a database store translates at
least what directories send (`userName eq`, `externalId eq`, `members[value eq]`), and keeps `userName` / `displayName`
unique with an index (409 `uniqueness`). `scim.NewMemoryUsers` and `scim.NewMemoryGroups` are for tests and
development. When a user's `active` turns false, the store (the application) ends their sessions and refresh tokens.
