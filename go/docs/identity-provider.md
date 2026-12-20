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

SCIM: `scim.ParseFilter`, `scim.CheckFilter`, `scim.Matches` and `scim.ApplyPatch` (all or nothing, 400 with a
`scimType`). The `/scim/v2` endpoints are deferred ([decision 26](../DECISIONS.md)).
