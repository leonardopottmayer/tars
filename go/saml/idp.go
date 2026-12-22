package saml

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/identityprovider"
)

// The NameID formats of spec/saml.md.
const (
	NameIDPersistent   = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent"
	NameIDEmailAddress = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress"
	NameIDUnspecified  = "urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified"
)

const (
	metadataPath     = "/saml/metadata"
	ssoPath          = "/saml/sso"
	callbackPath     = "/saml/callback"
	statusPrefix     = "urn:oasis:names:tc:SAML:2.0:status:"
	passwordContext  = "urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport"
	unknownContext   = "urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified"
	responseLifetime = 5 * time.Minute
	clockSkew        = time.Minute
	requestLifetime  = 3 * time.Minute
	pendingLifetime  = 10 * time.Minute
)

// XMLSigner is the XML signature port: an enveloped signature with exclusive canonicalization and SHA-256, placed
// right after the element's Issuer. xmldsig.New is the adapter over goxmldsig.
type XMLSigner interface {
	// Sign signs a standalone element (its namespaces declared on it) by its ID.
	Sign(element string) (string, error)
	// Verify checks the enveloped signature of the document's root against the certificate (PEM).
	Verify(document, certificatePEM string) bool
}

// ACS is an Assertion Consumer Service of a service provider.
type ACS struct {
	URL       string
	Index     int
	IsDefault bool
}

// ServiceProvider is a configured SP.
type ServiceProvider struct {
	EntityID     string
	DisplayName  string // what the login page shows
	ACS          []ACS  // one is the default: the one marked, else the first
	NameIDFormat string // default persistent
	// Attributes are the claims sent, and each one's attribute name.
	Attributes            map[string]string
	RequireSignedRequests bool
	SigningCertificatePEM string // the SP's, needed when requests must be signed
	SignResponse          bool   // signs the Response too; the Assertion always is
	AllowIdPInitiated     bool   // GET /saml/sso?sp=<entityID>
}

func (sp *ServiceProvider) defaultACS() ACS {
	for _, a := range sp.ACS {
		if a.IsDefault {
			return a
		}
	}
	return sp.ACS[0]
}

func (sp *ServiceProvider) nameIDFormat() string {
	if sp.NameIDFormat == "" {
		return NameIDPersistent
	}
	return sp.NameIDFormat
}

// IdentityProviderOptions configure an IdentityProvider.
type IdentityProviderOptions struct {
	Provider *identityprovider.Provider // the sign-in runs through its authorization flow
	Issuer   string                     // the provider's issuer, with no path
	Store    identityprovider.Store     // pending sign-ins and seen request IDs
	// FindAccount is the user's claims; nil refuses the sign-in (RequestDenied).
	FindAccount             func(ctx context.Context, subject string) (map[string]any, error)
	SigningCertificatePEM   string
	Signer                  XMLSigner
	WantAuthnRequestsSigned bool
	ServiceProviders        []ServiceProvider
	Now                     func() time.Time
}

// IdentityProvider is the SAML 2.0 identity provider of spec/saml.md: /saml/metadata, /saml/sso and /saml/callback,
// where the OpenID Connect provider's authorization flow comes back.
type IdentityProvider struct {
	o        IdentityProviderOptions
	sps      map[string]*ServiceProvider
	cert     string // base64 DER
	metadata string
}

// Clients are the provider clients the SPs sign in through: add them to identityprovider.Options.Clients. Each is
// first-party: an SP is configured by the application, which decided for its users.
func Clients(issuer string, sps []ServiceProvider) []identityprovider.Client {
	var out []identityprovider.Client
	for _, sp := range sps {
		name := sp.DisplayName
		if name == "" {
			name = sp.EntityID
		}
		out = append(out, identityprovider.Client{ID: sp.EntityID, Name: name, RedirectURIs: []string{issuer + callbackPath},
			GrantTypes: []string{"authorization_code"}, TokenEndpointAuthMethod: "none", FirstParty: true})
	}
	return out
}

// NewIdentityProvider checks o.
func NewIdentityProvider(o IdentityProviderOptions) (*IdentityProvider, error) {
	if o.Provider == nil || o.Store == nil || o.Signer == nil || o.FindAccount == nil || o.Issuer == "" {
		return nil, errors.New("saml: Provider, Issuer, Store, Signer and FindAccount are required")
	}
	block, _ := pem.Decode([]byte(o.SigningCertificatePEM))
	if block == nil {
		return nil, errors.New("saml: SigningCertificatePEM is not a PEM certificate")
	}
	if _, err := x509.ParseCertificate(block.Bytes); err != nil {
		return nil, err
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	idp := &IdentityProvider{o: o, sps: map[string]*ServiceProvider{}, cert: base64.StdEncoding.EncodeToString(block.Bytes)}
	for i := range o.ServiceProviders {
		sp := &o.ServiceProviders[i]
		if len(sp.ACS) == 0 {
			return nil, fmt.Errorf("saml: %s needs an Assertion Consumer Service", sp.EntityID)
		}
		if sp.RequireSignedRequests && sp.SigningCertificatePEM == "" {
			return nil, fmt.Errorf("saml: %s requires signed requests but has no certificate", sp.EntityID)
		}
		idp.sps[sp.EntityID] = sp
	}
	sso := o.Issuer + ssoPath
	idp.metadata = `<?xml version="1.0" encoding="UTF-8"?><md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="` + esc(idp.entityID()) + `">` +
		`<md:IDPSSODescriptor WantAuthnRequestsSigned="` + fmt.Sprint(o.WantAuthnRequestsSigned) + `" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">` +
		`<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>` + idp.cert + `</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>` +
		`<md:NameIDFormat>` + NameIDPersistent + `</md:NameIDFormat><md:NameIDFormat>` + NameIDEmailAddress + `</md:NameIDFormat><md:NameIDFormat>` + NameIDUnspecified + `</md:NameIDFormat>` +
		`<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="` + esc(sso) + `"/>` +
		`<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="` + esc(sso) + `"/>` +
		`</md:IDPSSODescriptor></md:EntityDescriptor>`
	return idp, nil
}

func (idp *IdentityProvider) entityID() string { return idp.o.Issuer + metadataPath }

func esc(s string) string { return html.EscapeString(s) }

func newID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return "_" + hex.EncodeToString(b)
}

func instant(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

type pending struct {
	SP, ACS, RequestID, RelayState, NameIDFormat string
	HasRelayState                                bool
}

type outcome struct {
	errTop, errSecond string
	nameID            string
	login             *identityprovider.Login
	claims            map[string]any
}

// response is the Response: a signed assertion, or only a status when the outcome is an error.
func (idp *IdentityProvider) response(p pending, sp *ServiceProvider, o outcome) (string, error) {
	at := idp.o.Now()
	inResponseTo := ""
	if p.RequestID != "" {
		inResponseTo = ` InResponseTo="` + esc(p.RequestID) + `"`
	}
	id := newID()
	head := `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="` + id + `" Version="2.0" IssueInstant="` + instant(at) + `" Destination="` + esc(p.ACS) + `"` + inResponseTo + `><saml:Issuer>` + esc(idp.entityID()) + `</saml:Issuer>`
	if o.errTop != "" {
		return head + `<samlp:Status><samlp:StatusCode Value="` + statusPrefix + o.errTop + `"><samlp:StatusCode Value="` + statusPrefix + o.errSecond + `"/></samlp:StatusCode></samlp:Status></samlp:Response>`, nil
	}
	expires := instant(at.Add(responseLifetime))
	var attributes strings.Builder
	for claim, name := range sp.Attributes {
		value, ok := o.claims[claim]
		if !ok || value == nil {
			continue
		}
		values, isList := value.([]any)
		if !isList {
			values = []any{value}
		}
		attributes.WriteString(`<saml:Attribute Name="` + esc(name) + `" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">`)
		for _, v := range values {
			attributes.WriteString(`<saml:AttributeValue>` + esc(fmt.Sprint(v)) + `</saml:AttributeValue>`)
		}
		attributes.WriteString(`</saml:Attribute>`)
	}
	statement := ""
	if attributes.Len() > 0 {
		statement = `<saml:AttributeStatement>` + attributes.String() + `</saml:AttributeStatement>`
	}
	context := unknownContext
	if len(o.login.AMR) == 1 && o.login.AMR[0] == "pwd" {
		context = passwordContext
	}
	assertion := `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="` + newID() + `" Version="2.0" IssueInstant="` + instant(at) + `"><saml:Issuer>` + esc(idp.entityID()) + `</saml:Issuer>` +
		`<saml:Subject><saml:NameID Format="` + esc(p.NameIDFormat) + `">` + esc(o.nameID) + `</saml:NameID>` +
		`<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="` + expires + `" Recipient="` + esc(p.ACS) + `"` + inResponseTo + `/></saml:SubjectConfirmation></saml:Subject>` +
		`<saml:Conditions NotBefore="` + instant(at.Add(-clockSkew)) + `" NotOnOrAfter="` + expires + `"><saml:AudienceRestriction><saml:Audience>` + esc(sp.EntityID) + `</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
		`<saml:AuthnStatement AuthnInstant="` + instant(time.Unix(o.login.AuthTime, 0)) + `" SessionIndex="` + newID() + `"><saml:AuthnContext><saml:AuthnContextClassRef>` + context + `</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
		statement + `</saml:Assertion>`
	signed, err := idp.o.Signer.Sign(assertion)
	if err != nil {
		return "", err
	}
	signed = strings.TrimPrefix(strings.TrimSpace(signed), `<?xml version="1.0" encoding="UTF-8"?>`)
	doc := head + `<samlp:Status><samlp:StatusCode Value="` + statusPrefix + `Success"/></samlp:Status>` + signed + `</samlp:Response>`
	if sp.SignResponse {
		return idp.o.Signer.Sign(doc)
	}
	return doc, nil
}

func (idp *IdentityProvider) post(w http.ResponseWriter, p pending, sp *ServiceProvider, o outcome) {
	doc, err := idp.response(p, sp, o)
	if err != nil {
		http.Error(w, "SAML response could not be signed", 500)
		return
	}
	field := func(name, value string) string {
		return `<input type="hidden" name="` + name + `" value="` + esc(value) + `">`
	}
	body := `<!DOCTYPE html><html><body onload="document.forms[0].submit()"><form method="post" action="` + esc(p.ACS) + `">` +
		field("SAMLResponse", base64.StdEncoding.EncodeToString([]byte(doc)))
	if p.HasRelayState {
		body += field("RelayState", p.RelayState)
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(body + `<noscript><button>Continue</button></noscript></form></body></html>`))
}

func refuse(w http.ResponseWriter, detail string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(400)
	w.Write([]byte("SAML request refused: " + detail))
}

// accept checks a request; anything wrong here is refused on a page, never posted to an ACS URL not yet trusted.
func (idp *IdentityProvider) accept(ctx context.Context, r *AuthnRequest, signatureValid func(*ServiceProvider) bool) (*ServiceProvider, string, error) {
	sp := idp.sps[r.Issuer]
	if sp == nil {
		return nil, "", errors.New("unknown service provider")
	}
	acs := ""
	for _, a := range sp.ACS {
		if (r.AssertionConsumerServiceURL != "" && a.URL == r.AssertionConsumerServiceURL) ||
			(r.AssertionConsumerServiceURL == "" && r.AssertionConsumerServiceIndex != nil && a.Index == *r.AssertionConsumerServiceIndex) {
			acs = a.URL
		}
	}
	if r.AssertionConsumerServiceURL == "" && r.AssertionConsumerServiceIndex == nil {
		acs = sp.defaultACS().URL
	}
	if acs == "" {
		return nil, "", errors.New("unknown Assertion Consumer Service")
	}
	if r.Destination != "" && r.Destination != idp.o.Issuer+ssoPath {
		return nil, "", errors.New("wrong Destination")
	}
	if d := idp.o.Now().Sub(r.IssueInstant); d > requestLifetime || d < -requestLifetime {
		return nil, "", errors.New("IssueInstant out of range")
	}
	if (sp.RequireSignedRequests || idp.o.WantAuthnRequestsSigned) && (sp.SigningCertificatePEM == "" || !signatureValid(sp)) {
		return nil, "", errors.New("missing or invalid signature")
	}
	// Atomic: of two racing copies of one request, one is accepted. A copy older than the lifetime was refused above.
	if fresh, err := idp.o.Store.SetIfAbsent(ctx, "saml-request:"+r.Issuer+":"+r.ID, true, 2*requestLifetime); err != nil || !fresh {
		return nil, "", errors.New("replayed request")
	}
	return sp, acs, nil
}

func randomURL(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// begin sends the browser through the provider's authorization flow.
func (idp *IdentityProvider) begin(w http.ResponseWriter, r *http.Request, p pending, prompt string) {
	sp := idp.sps[p.SP]
	allowed := sp.nameIDFormat()
	if p.NameIDFormat != allowed && p.NameIDFormat != NameIDUnspecified {
		idp.post(w, p, sp, outcome{errTop: "Requester", errSecond: "InvalidNameIDPolicy"})
		return
	}
	p.NameIDFormat = allowed
	state := randomURL(16)
	if err := idp.o.Store.Set(r.Context(), "saml-pending:"+state, p, pendingLifetime); err != nil {
		http.Error(w, "the sign-in could not be stored", 500)
		return
	}
	// The code is read in place, never exchanged: PKCE and the nonce are there because the provider wants them.
	challenge := sha256.Sum256([]byte(randomURL(32)))
	q := url.Values{"client_id": {sp.EntityID}, "response_type": {"code"}, "redirect_uri": {idp.o.Issuer + callbackPath}, "scope": {"openid"},
		"state": {state}, "nonce": {randomURL(16)}, "code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])}, "code_challenge_method": {"S256"}}
	if prompt != "" {
		q.Set("prompt", prompt)
	}
	http.Redirect(w, r, "/connect/authorize?"+q.Encode(), http.StatusSeeOther)
}

func (idp *IdentityProvider) finish(w http.ResponseWriter, r *http.Request) {
	ctx, q := r.Context(), r.URL.Query()
	key := "saml-pending:" + q.Get("state")
	var p pending
	if found, _ := idp.o.Store.Get(ctx, key, &p); !found || q.Get("state") == "" {
		refuse(w, "unknown or expired sign-in")
		return
	}
	_ = idp.o.Store.Delete(ctx, key)
	sp := idp.sps[p.SP]
	if sp == nil {
		refuse(w, "unknown service provider")
		return
	}
	fail := func(second string) { idp.post(w, p, sp, outcome{errTop: "Responder", errSecond: second}) }
	switch q.Get("error") {
	case "":
	case "access_denied":
		fail("AuthnFailed")
		return
	case "login_required", "interaction_required", "consent_required":
		fail("NoPassive")
		return
	default:
		fail("RequestDenied")
		return
	}
	login, ok := idp.o.Provider.TakeCode(ctx, q.Get("code"), sp.EntityID)
	if !ok {
		refuse(w, "invalid code")
		return
	}
	claims, err := idp.o.FindAccount(ctx, login.Subject)
	if err != nil || claims == nil {
		fail("RequestDenied")
		return
	}
	nameID := login.Subject
	if p.NameIDFormat == NameIDEmailAddress {
		nameID, _ = claims["email"].(string)
		if nameID == "" {
			fail("InvalidNameIDPolicy")
			return
		}
	}
	idp.post(w, p, sp, outcome{nameID: nameID, login: login, claims: claims})
}

// ServeHTTP serves /saml/metadata, /saml/sso and /saml/callback; other paths are 404.
func (idp *IdentityProvider) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == metadataPath && r.Method == http.MethodGet:
		w.Header().Set("Content-Type", "application/samlmetadata+xml")
		w.Write([]byte(idp.metadata))
		return
	case r.URL.Path == callbackPath && r.Method == http.MethodGet:
		idp.finish(w, r)
		return
	case r.URL.Path != ssoPath:
		http.NotFound(w, r)
		return
	}
	q := r.URL.Query()
	if r.Method == http.MethodGet && q.Has("sp") {
		sp := idp.sps[q.Get("sp")]
		if sp == nil || !sp.AllowIdPInitiated {
			refuse(w, "IdP-initiated sign-in is off for this service provider")
			return
		}
		idp.begin(w, r, pending{SP: sp.EntityID, ACS: sp.defaultACS().URL, RelayState: q.Get("RelayState"), HasRelayState: q.Has("RelayState"), NameIDFormat: sp.nameIDFormat()}, "")
		return
	}
	var fields url.Values
	var request *AuthnRequest
	var signatureValid func(*ServiceProvider) bool
	var err error
	switch r.Method {
	case http.MethodGet:
		fields = q
		var doc string
		if doc, err = Inflate(q.Get("SAMLRequest")); err == nil {
			request, err = ParseAuthnRequest(doc)
		}
		signatureValid = func(sp *ServiceProvider) bool {
			return VerifyRedirectSignature(r.URL.RawQuery, sp.SigningCertificatePEM)
		}
	case http.MethodPost:
		r.Body = http.MaxBytesReader(w, r.Body, maxXMLBytes*2)
		if err = r.ParseForm(); err != nil {
			break
		}
		fields = r.PostForm
		var doc string
		if doc, err = Decode(fields.Get("SAMLRequest")); err == nil {
			request, err = ParseAuthnRequest(doc)
		}
		signatureValid = func(sp *ServiceProvider) bool { return idp.o.Signer.Verify(doc, sp.SigningCertificatePEM) }
	default:
		w.Header().Set("Allow", "GET, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if err != nil {
		refuse(w, err.Error())
		return
	}
	sp, acs, err := idp.accept(r.Context(), request, signatureValid)
	if err != nil {
		refuse(w, err.Error())
		return
	}
	format := request.NameIDFormat
	if format == "" {
		format = NameIDUnspecified
	}
	prompt := ""
	if request.IsPassive {
		prompt = "none"
	} else if request.ForceAuthn {
		prompt = "login"
	}
	idp.begin(w, r, pending{SP: sp.EntityID, ACS: acs, RequestID: request.ID, RelayState: fields.Get("RelayState"), HasRelayState: fields.Has("RelayState"), NameIDFormat: format}, prompt)
}
