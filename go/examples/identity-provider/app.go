// The identity provider example: an OpenID Connect provider and a SAML identity provider, the counterpart of the .NET
// and Node examples. ISSUER is its own URL; DOTNET_BASE is where the .NET example's SAML SP has its ACS.
package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net/http"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/identity"
	"github.com/leonardopottmayer/tars/go/identityprovider"
	"github.com/leonardopottmayer/tars/go/saml"
	"github.com/leonardopottmayer/tars/go/saml/xmldsig"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

// The names the .NET example (dotnet/examples/Pottmayer.Tars.Examples.IdentityProvider) has in appsettings.json:
// the client of this provider that stands for an app of the .NET side, the API its tokens are for, and its SAML SP.
const (
	clientID    = "dotnet-app"
	redirectURI = "https://dotnet-app.example/cb"
	resource    = "https://dotnet-api.example"
	spEntityID  = "https://dotnet-sp.example/saml"
)

// The example's sign-in is a header, X-Example-User: the user named there is signed in. Never do this in an
// application; it stands for the application's login page.
func exampleUser(r *http.Request) (*usercontext.User, error) {
	sub := r.Header.Get("X-Example-User")
	if sub == "" {
		return nil, nil
	}
	return &usercontext.User{ID: sub, ClientID: "example", Claims: map[string]any{"iat": float64(time.Now().Unix()), "amr": []any{"pwd"}}}, nil
}

func findAccount(_ context.Context, sub string) (map[string]any, error) {
	return map[string]any{"email": sub + "@example.com", "email_verified": true, "name": "User " + sub}, nil
}

// Example keys, new on every start. Never do this in an application: tokens and SPs would stop trusting it.
func exampleKeys() (tokenKey, samlCert, samlKey string) {
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(ec)
	rk, _ := rsa.GenerateKey(rand.Reader, 2048)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Tars example identity provider"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(1, 0, 0)}
	cert, _ := x509.CreateCertificate(rand.Reader, tpl, tpl, &rk.PublicKey, rk)
	rder, _ := x509.MarshalPKCS8PrivateKey(rk)
	encode := func(kind string, b []byte) string {
		return string(pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: b}))
	}
	return encode("PRIVATE KEY", der), encode("CERTIFICATE", cert), encode("PRIVATE KEY", rder)
}

// newApp is the provider at issuer, whose SAML SP is the .NET example's (its ACS at dotnetBase/sp/acs).
func newApp(issuer, dotnetBase string) (http.Handler, error) {
	tokenKey, samlCert, samlKey := exampleKeys()
	tokens, err := identity.NewIssuer(identity.IssuerOptions{Issuer: issuer, Audience: []string{resource}, Keys: []identity.SigningKey{{KID: "example", PrivateKeyPEM: tokenKey}}})
	if err != nil {
		return nil, err
	}
	store := caching.NewMemory(caching.Options{})
	sps := []saml.ServiceProvider{{EntityID: spEntityID, ACS: []saml.ACS{{URL: dotnetBase + "/sp/acs"}}, NameIDFormat: saml.NameIDEmailAddress,
		Attributes: map[string]string{"email": "email", "name": "name"}}}
	provider, err := identityprovider.NewProvider(identityprovider.Options{
		Issuer: issuer, Tokens: tokens, Store: store, Authenticate: exampleUser, FindAccount: findAccount,
		LoginURL: "https://app.example/login", ConsentURL: "https://app.example/consent", DeviceURL: "https://app.example/device",
		Resources: []identityprovider.Resource{{URI: resource}},
		Clients: append([]identityprovider.Client{{ID: clientID, RedirectURIs: []string{redirectURI}, GrantTypes: []string{"authorization_code", "refresh_token"}}},
			saml.Clients(issuer, sps)...),
	})
	if err != nil {
		return nil, err
	}
	signer, err := xmldsig.New(samlCert, samlKey)
	if err != nil {
		return nil, err
	}
	idp, err := saml.NewIdentityProvider(saml.IdentityProviderOptions{Provider: provider, Issuer: issuer, Store: store, FindAccount: findAccount,
		SigningCertificatePEM: samlCert, Signer: signer, ServiceProviders: sps})
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.Handle("/saml/", idp)
	mux.Handle("/", provider)
	return mux, nil
}
