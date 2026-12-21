# Identity provider rules and SAML

The authorization server itself is deferred ([decision 25](../DECISIONS.md)); these are the rules of
spec/identity-provider.md and spec/saml.md, which a resource server needs too.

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
