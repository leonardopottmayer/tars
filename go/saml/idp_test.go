package saml_test

import (
	"bytes"
	"compress/flate"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"html"
	"io"
	"math/big"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/beevik/etree"
	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/identity"
	"github.com/leonardopottmayer/tars/go/identityprovider"
	"github.com/leonardopottmayer/tars/go/saml"
	"github.com/leonardopottmayer/tars/go/saml/xmldsig"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

func rsaPair(t *testing.T) (string, string) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "idp"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, _ := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	k, _ := x509.MarshalPKCS8PrivateKey(key)
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})), string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: k}))
}

const spID = "https://sp.example/saml"

func setup(t *testing.T) (*httptest.Server, string) {
	var handler http.Handler
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(w, r) }))
	t.Cleanup(srv.Close)
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(ec)
	tokens, _ := identity.NewIssuer(identity.IssuerOptions{Issuer: srv.URL, Audience: []string{"tars"},
		Keys: []identity.SigningKey{{KID: "k", PrivateKeyPEM: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))}}})
	store := caching.NewMemory(caching.Options{})
	sps := []saml.ServiceProvider{{EntityID: spID, ACS: []saml.ACS{{URL: "https://sp.example/acs", Index: 0}}, Attributes: map[string]string{"email": "mail"}, AllowIdPInitiated: true, SignResponse: true}}
	accounts := func(_ context.Context, sub string) (map[string]any, error) {
		return map[string]any{"email": sub + "@example.com"}, nil
	}
	provider, err := identityprovider.NewProvider(identityprovider.Options{Issuer: srv.URL, Tokens: tokens, Store: store,
		LoginURL: "https://app.example/login", ConsentURL: "https://app.example/consent", DeviceURL: "https://app.example/device",
		Authenticate: func(r *http.Request) (*usercontext.User, error) {
			return &usercontext.User{ID: "ana", Claims: map[string]any{"iat": float64(time.Now().Unix()), "amr": []any{"pwd"}}}, nil
		},
		FindAccount: accounts, Clients: saml.Clients(srv.URL, sps)})
	if err != nil {
		t.Fatal(err)
	}
	cert, key := rsaPair(t)
	signer, err := xmldsig.New(cert, key)
	if err != nil {
		t.Fatal(err)
	}
	idp, err := saml.NewIdentityProvider(saml.IdentityProviderOptions{Provider: provider, Issuer: srv.URL, Store: store, FindAccount: accounts,
		SigningCertificatePEM: cert, Signer: signer, ServiceProviders: sps})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("/saml/", idp)
	mux.Handle("/", provider)
	handler = mux
	return srv, cert
}

var fieldRe = regexp.MustCompile(`name="(\w+)" value="([^"]*)"`)

// follow runs the browser through the login to the form posted to the SP.
func follow(t *testing.T, c *http.Client, base, u string) map[string]string {
	t.Helper()
	for range 10 {
		if strings.HasPrefix(u, "/") {
			u = base + u
		}
		res, err := c.Get(u)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode == 200 {
			fields := map[string]string{}
			for _, m := range fieldRe.FindAllStringSubmatch(string(body), -1) {
				fields[m[1]] = html.UnescapeString(m[2])
			}
			return fields
		}
		if res.StatusCode != 303 {
			t.Fatal(res.StatusCode, string(body))
		}
		loc := res.Header.Get("Location")
		if strings.HasPrefix(loc, "https://app.example/login?interaction=") {
			id := strings.TrimPrefix(loc, "https://app.example/login?interaction=")
			res, _ := c.Post(base+"/connect/interactions/"+id+"/login", "application/json", strings.NewReader("{}"))
			res.Body.Close()
			loc = "/connect/resume?interaction=" + id
		}
		u = loc
	}
	t.Fatal("too many redirects")
	return nil
}

func redirectRequest(id, issuer, format string, instant time.Time) string {
	doc := fmt.Sprintf(`<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="%s" Version="2.0" IssueInstant="%s"><saml:Issuer>%s</saml:Issuer><samlp:NameIDPolicy Format="%s"/></samlp:AuthnRequest>`,
		id, instant.UTC().Format(time.RFC3339), issuer, format)
	var b bytes.Buffer
	w, _ := flate.NewWriter(&b, flate.DefaultCompression)
	w.Write([]byte(doc))
	w.Close()
	return url.Values{"SAMLRequest": {base64.StdEncoding.EncodeToString(b.Bytes())}, "RelayState": {"r1"}}.Encode()
}

func TestIdentityProvider(t *testing.T) {
	srv, cert := setup(t)
	jar, _ := cookiejar.New(nil)
	c := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

	res, _ := c.Get(srv.URL + "/saml/metadata")
	meta, _ := io.ReadAll(res.Body)
	if res.Header.Get("Content-Type") != "application/samlmetadata+xml" || !strings.Contains(string(meta), `entityID="`+srv.URL+`/saml/metadata"`) {
		t.Fatal(string(meta))
	}

	query := redirectRequest("_req1", spID, saml.NameIDUnspecified, time.Now())
	fields := follow(t, c, srv.URL, "/saml/sso?"+query)
	if fields["RelayState"] != "r1" {
		t.Fatal(fields)
	}
	doc, _ := base64.StdEncoding.DecodeString(fields["SAMLResponse"])
	signer, _ := xmldsig.New(rsaPair(t))
	if !signer.Verify(string(doc), cert) {
		t.Fatal("the Response signature does not verify")
	}
	x := etree.NewDocument()
	x.ReadFromBytes(doc)
	assertion := x.Root().FindElement("./Assertion")
	if assertion.SelectElement("Signature") == nil || assertion.ChildElements()[1].Tag != "Signature" {
		t.Fatal("the signature is not right after the Issuer")
	}
	if x.Root().SelectAttrValue("InResponseTo", "") != "_req1" ||
		assertion.FindElement("./Subject/NameID").Text() != "ana" ||
		assertion.FindElement("./Subject/NameID").SelectAttrValue("Format", "") != saml.NameIDPersistent ||
		assertion.FindElement("./AuthnStatement/AuthnContext/AuthnContextClassRef").Text() != "urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport" ||
		assertion.FindElement("./AttributeStatement/Attribute[@Name='mail']/AttributeValue").Text() != "ana@example.com" ||
		!regexp.MustCompile(`^_[0-9a-f]{32}$`).MatchString(x.Root().SelectAttrValue("ID", "")) {
		t.Fatal(string(doc))
	}
	alone := etree.NewDocument()
	alone.SetRoot(assertion.Copy())
	alone.Root().CreateAttr("xmlns:saml", "urn:oasis:names:tc:SAML:2.0:assertion")
	if s, _ := alone.WriteToString(); !signer.Verify(s, cert) {
		t.Fatal("the Assertion signature does not verify")
	}

	// Replay, unknown SP, stale request: refused on a page.
	for _, q := range []string{query, redirectRequest("_req2", "https://evil.example", saml.NameIDUnspecified, time.Now()), redirectRequest("_req3", spID, saml.NameIDUnspecified, time.Now().Add(-time.Hour))} {
		if res, _ := c.Get(srv.URL + "/saml/sso?" + q); res.StatusCode != 400 {
			t.Fatal(res.StatusCode)
		}
	}
	// A NameID format the SP is not configured for: InvalidNameIDPolicy, posted.
	fields = follow(t, c, srv.URL, "/saml/sso?"+redirectRequest("_req4", spID, saml.NameIDEmailAddress, time.Now()))
	doc, _ = base64.StdEncoding.DecodeString(fields["SAMLResponse"])
	if !strings.Contains(string(doc), "status:InvalidNameIDPolicy") {
		t.Fatal(string(doc))
	}
	// IdP-initiated.
	fields = follow(t, c, srv.URL, "/saml/sso?sp="+url.QueryEscape(spID))
	doc, _ = base64.StdEncoding.DecodeString(fields["SAMLResponse"])
	if !strings.Contains(string(doc), "status:Success") || strings.Contains(string(doc), "InResponseTo") {
		t.Fatal(string(doc))
	}
}
