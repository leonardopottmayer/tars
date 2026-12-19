# Security / Identity provider / SAML

Single sign-on for applications that speak only SAML 2.0: the Tars application is the identity provider and the
other application the service provider (SP). The profile is in [spec/saml.md](../../../../spec/saml.md): Web Browser
SSO, SP-initiated (and IdP-initiated when turned on), requests over HTTP-Redirect or HTTP-POST, responses over
HTTP-POST. Single Logout, encrypted assertions and the Artifact binding are not in v1.

The user signs in through the provider's [interactions](./overview.md), as for OpenID Connect: the application's login
page, then back. There is no consent screen. The provider's session cookie gives single sign-on across SAML SPs and
OpenID Connect clients alike.

---

## Packages

| Package | Level | Role |
|---|---|---|
| `Pottmayer.Tars.Security.Identity.Provider.Saml` | Runtime | `SamlOptions`, `SamlRequests` (decoding, HTTP-Redirect signatures), `ISamlEngine` |
| `Pottmayer.Tars.Security.Identity.Provider.Saml.ITfoxtec` | Adapter | `ITfoxtecSamlEngine`: signed responses, metadata, HTTP-POST request signatures |
| `Pottmayer.Tars.Security.Identity.Provider.Saml.AspNetCore` | ASP.NET Core | `/saml/metadata` and `/saml/sso` |

## Registration

On top of the [provider's registration](./overview.md#registration) (its options, stores, interactions, session
scheme, an `IProviderUserService` and a `TimeProvider`):

```csharp
builder.AddTarsSamlOptions();                          // Tars:Security:IdentityProvider:Saml, validated at startup
builder.Services.AddTarsSamlITfoxtecEngine();          // the ISamlEngine; needs nothing
```

```csharp
app.MapTarsSamlEndpoints();                            // needs both of the above, the provider's interactions,
                                                       // IArtifactStore, IProviderUserService, TimeProvider and the
                                                       // identity's options (the issuer)
```

## Configuration

```json
{
  "Tars": {
    "Security": {
      "IdentityProvider": {
        "Saml": {
          "SigningCertificatePem": "-----BEGIN CERTIFICATE-----…",
          "SigningKeyPem": "-----BEGIN PRIVATE KEY-----…",
          "ServiceProviders": [
            {
              "EntityId": "https://wiki.example/saml",
              "DisplayName": "Wiki",
              "AssertionConsumerServices": [ { "Url": "https://wiki.example/saml/acs", "Index": 0, "IsDefault": true } ],
              "Attributes": { "email": "", "name": "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name" },
              "RequireSignedRequests": false
            }
          ]
        }
      }
    }
  }
}
```

- The signing key is the SAML one, an RSA 2048-bit key with a certificate, separate from the ES256 token keys:
  `openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=id.example" -keyout saml.key -out saml.crt`.
- The `entityID` is `{issuer}/saml/metadata`; SPs are configured from that URL.
- `Attributes` maps a claim of `IProviderUserService` to its attribute name; an empty name keeps the claim's.
- `NameIdFormat` is persistent (the `sub`) by default, or emailAddress, or unspecified.
- `RequireSignedRequests` needs `SigningCertificatePem`, the SP's certificate. `SignResponse` signs the `Response` as
  well as the assertion. `AllowIdpInitiated` turns on `GET /saml/sso?sp=…` for that SP.
- `ResponseLifetime` (5 minutes), `ClockSkew` (1 minute) and `RequestLifetime` (3 minutes) are the spec's defaults.

## Notes

- An SP's HTTP-POST request is cross-site, so the provider's cookies don't come with it: the request is checked, kept
  for `RequestLifetime` and the browser is sent back to `/saml/sso?request=…` with a GET, which brings them.
- A request that fails a check (unknown SP or ACS URL, wrong `Destination`, too old, replayed, a bad signature) gets a
  plain `400` page and is never posted back. Errors after that are posted to the ACS URL as a `Response` with a
  nested status: `NoPassive`, `InvalidNameIDPolicy`, `AuthnFailed` (the user aborted), `RequestDenied` (the user can't
  sign in).
- Request ids are remembered in the `IArtifactStore` with `TryAddAsync`, one insert that fails when the id is there:
  of two copies of a request racing each other, only one passes.
