# SAML (v1)

Single sign-on for applications that speak only SAML 2.0 (older enterprise software, some SaaS products): the Tars application is the **identity provider** and the other application the service provider (SP). This contract fixes the Tars profile of SAML 2.0 (Core, Bindings, Profiles and Metadata, OASIS 2005), so an SP configured against one implementation signs in through the other.

Profile: Web Browser SSO, SP-initiated (and IdP-initiated when turned on), requests over HTTP-Redirect or HTTP-POST, responses over HTTP-POST. Not in v1: Single Logout, encrypted assertions, the Artifact binding, ECP, attribute queries.

## Endpoints

Under the issuer URL:

| Path | What |
|---|---|
| `/saml/metadata` | the identity provider's metadata (`EntityDescriptor` with an `IDPSSODescriptor`), `application/samlmetadata+xml` |
| `/saml/sso` | single sign-on, `GET` (HTTP-Redirect) and `POST` (HTTP-POST) |

The identity provider's `entityID` is the metadata URL. The metadata lists the signing certificate (`KeyDescriptor use="signing"`), the two `SingleSignOnService` bindings, the NameID formats below and `WantAuthnRequestsSigned` as configured.

## Service providers

Only configured SPs are served: `entityID`, one or more Assertion Consumer Service URLs (with their `index`, one the default), the NameID format, the attributes to send, whether requests must be signed and, if so, the SP's signing certificate. An application may load them from the SP's metadata. There is no dynamic registration.

## The request

An `AuthnRequest` arrives:

- **HTTP-Redirect**: `SAMLRequest` is the request XML compressed with raw DEFLATE (RFC 1951), then base64, then URL-encoded, with `RelayState`, and when signed, `SigAlg` and `Signature`. The signature covers the octets `SAMLRequest=<value>&RelayState=<value>&SigAlg=<value>` (RelayState left out when absent), **with the values exactly as they were encoded in the received URL**, in that order whatever their order in the URL (Bindings, section 3.4.4.1).
- **HTTP-POST**: `SAMLRequest` is the request XML in base64, in a form field; when signed, the signature is an enveloped XML signature in the request.

It is accepted when:

- its `Issuer` is a configured SP;
- `AssertionConsumerServiceURL` is one of that SP's (compared exactly), or `AssertionConsumerServiceIndex` names one, or neither is present and the default is used;
- `Destination`, when present, is this `/saml/sso` URL;
- `IssueInstant` is within 3 minutes of now, and its `ID` has not been seen in that window;
- it is signed with the SP's certificate when the SP requires it. Accepted signature algorithms: `http://www.w3.org/2001/04/xmldsig-more#rsa-sha256` and `…#ecdsa-sha256`; SHA-1 is refused.

A request that fails any of these, or whose SP or ACS URL is unknown, gets an error page from the identity provider and is **never** posted back: the ACS URL is not trusted yet.

`ForceAuthn="true"` asks for a new login (like `max_age=0`); `IsPassive="true"` forbids any screen (like `prompt=none`) and fails with `NoPassive` when the user would have to sign in. A `NameIDPolicy` `Format` the SP may not use fails with `InvalidNameIDPolicy`.

## Login

The user signs in through an [interaction](identity-provider.md#interactions-login-and-consent-screens), as for OpenID Connect: the application's login page, then back to the identity provider. There is no consent screen: an SP is configured by the application, which decided for its users. In the interaction, `client` carries the SP's `entityID` as `client_id` and its display name.

## The response

The identity provider posts a `Response` to the ACS URL with an auto-submitting HTML form (HTTP-POST binding), with `SAMLResponse` (the XML in base64) and the request's `RelayState`.

| Element | Value |
|---|---|
| `Response/@Destination` | the ACS URL |
| `Response/@InResponseTo` | the request's `ID` (absent for IdP-initiated) |
| `Issuer` | the identity provider's `entityID` |
| `Status` | `urn:oasis:names:tc:SAML:2.0:status:Success` |
| `Assertion/Subject/NameID` | per the SP's format, below |
| `SubjectConfirmation` | method `bearer`, with `Recipient` (the ACS URL), `InResponseTo` and `NotOnOrAfter` (5 minutes) |
| `Conditions` | `NotBefore` (now minus 1 minute of skew), `NotOnOrAfter` (5 minutes), `AudienceRestriction` with the SP's `entityID` |
| `AuthnStatement` | `AuthnInstant` (the login's `auth_time`), `SessionIndex`, `AuthnContextClassRef` |
| `AttributeStatement` | the SP's attributes, below |

Every `ID` is `_` followed by 32 lowercase hex characters (an XML ID can't start with a digit).

**Signing**: the `Assertion` is signed, always; the `Response` too when the SP asks. Enveloped signature, exclusive canonicalization (`http://www.w3.org/2001/10/xml-exc-c14n#`), SHA-256 digest, `rsa-sha256` by default. The key is the identity provider's SAML signing key, an RSA 2048-bit key with a certificate, **separate** from the ES256 token keys: most SPs don't accept ECDSA. An application may configure an ECDSA certificate for SPs that do.

**NameID formats**:

| Format | Value |
|---|---|
| `urn:oasis:names:tc:SAML:2.0:nameid-format:persistent` (default) | the user's `sub` |
| `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | the user's e-mail |
| `urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified` | the user's `sub` |

**AuthnContextClassRef**: `urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport` when the login's `amr` has `pwd` and nothing else, otherwise `urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified`.

**Attributes**: the user's claims ([identity provider](identity-provider.md#scopes-and-claims) names: `email`, `name`, `given_name`, `family_name`, …), each an `Attribute` with `NameFormat` `urn:oasis:names:tc:SAML:2.0:attrname-format:basic` and the claim's name, unless the SP's configuration renames it (Entra-style URIs, for instance).

**Errors** after the request was accepted are posted back as a `Response` with no assertion and the status `urn:oasis:names:tc:SAML:2.0:status:Requester` or `…:Responder` with a second-level status: `AuthnFailed` (the user aborted), `NoPassive`, `InvalidNameIDPolicy`, `RequestDenied` (the application refused this user for this SP).

## IdP-initiated sign-in

`GET /saml/sso?sp=<entityID>&RelayState=<value>`, off by default (an unsolicited response can't be tied to a request the SP made). When on for an SP, it posts a response without `InResponseTo` to that SP's default ACS URL.

## Customizing

The paths, the lifetimes, the clock skew, the signing algorithm and certificate, whether IdP-initiated sign-in is on and the attribute names per SP are configuration. The defaults are above.

Vectors: [`conformance/saml.json`](conformance/saml.json): HTTP-Redirect requests and the fields they decode into, and HTTP-Redirect signatures to accept or refuse. A signed response is checked by the interop tests instead: each implementation's response is verified by an SP library of the other language.
