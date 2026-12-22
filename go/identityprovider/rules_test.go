package identityprovider_test

import (
	"crypto/x509"
	"encoding/base64"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/identityprovider"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
)

type vectors struct {
	PKCE []struct {
		Reason, Verifier, Challenge string
		Fails                       bool
	} `json:"pkce"`
	RedirectURIs []struct {
		Reason, Registered, Requested string
		Matches                       bool
	} `json:"redirectUris"`
	RegistrableRedirectURIs []struct {
		URI   string `json:"uri"`
		Valid bool
	} `json:"registrableRedirectUris"`
	ClientIDMetadataURLs []struct {
		URL, Reason string
		Valid       bool
	} `json:"clientIdMetadataUrls"`
	DeviceUserCodes struct {
		Display   []struct{ Code, Shown string }
		Normalize []struct{ Input, Normalized string }
	}
	Now                  int64
	ProofLifetimeSeconds int64
	TokenURL             string `json:"tokenUrl"`
	AccessToken          string
	DPoPToken            []struct {
		Reason, Proof, JKT string
		Fails              bool
	} `json:"dpopToken"`
	DPoPResource []struct {
		Reason, URL, Proof, JKT string
		Fails                   bool
	} `json:"dpopResource"`
	Certificates []struct {
		DERBase64        string `json:"derBase64"`
		ClientCertHeader string
		SubjectDN        string `json:"subjectDn"`
		X5t              string `json:"x5t#S256"`
	}
	ResourceMetadataURLs            []struct{ Resource, Metadata string }    `json:"resourceMetadataUrls"`
	AuthorizationServerMetadataURLs []struct{ Issuer, OAuth, OpenID string } `json:"authorizationServerMetadataUrls"`
}

func TestConformance(t *testing.T) {
	var v vectors
	conformance.Load(t, "identity-provider", &v)
	for _, c := range v.PKCE {
		if c.Fails {
			if identityprovider.IsValidPKCEVerifier(c.Verifier) {
				t.Errorf("pkce %s accepted", c.Reason)
			}
		} else if identityprovider.PKCEChallenge(c.Verifier) != c.Challenge || !identityprovider.VerifyPKCE(c.Verifier, c.Challenge) {
			t.Errorf("pkce %s", c.Reason)
		}
	}
	for _, c := range v.RedirectURIs {
		if identityprovider.RedirectURIMatches(c.Registered, c.Requested) != c.Matches {
			t.Errorf("redirect %s", c.Reason)
		}
	}
	for _, c := range v.RegistrableRedirectURIs {
		if identityprovider.IsRegistrableRedirectURI(c.URI) != c.Valid {
			t.Errorf("registrable %s", c.URI)
		}
	}
	for _, c := range v.ClientIDMetadataURLs {
		if identityprovider.IsValidClientIDMetadataURL(c.URL) != c.Valid {
			t.Errorf("client id metadata %s (%s)", c.URL, c.Reason)
		}
	}
	for _, c := range v.DeviceUserCodes.Display {
		if identityprovider.DisplayDeviceUserCode(c.Code) != c.Shown {
			t.Errorf("display %s", c.Code)
		}
	}
	for _, c := range v.DeviceUserCodes.Normalize {
		if identityprovider.NormalizeDeviceUserCode(c.Input) != c.Normalized {
			t.Errorf("normalize %q", c.Input)
		}
	}
	now, life := time.Unix(v.Now, 0), time.Duration(v.ProofLifetimeSeconds)*time.Second
	for _, c := range v.DPoPToken {
		p, err := identityprovider.VerifyDPoP(c.Proof, identityprovider.DPoPRequest{Method: "POST", URL: v.TokenURL, Now: now, Lifetime: life})
		if (err != nil) != c.Fails || (!c.Fails && p.JKT != c.JKT) {
			t.Errorf("dpop token %s: %+v %v", c.Reason, p, err)
		}
	}
	for _, c := range v.DPoPResource {
		p, err := identityprovider.VerifyDPoP(c.Proof, identityprovider.DPoPRequest{Method: "GET", URL: c.URL, Now: now, Lifetime: life, AccessToken: v.AccessToken})
		bound := err == nil && p.JKT == c.JKT // the token's cnf.jkt
		if bound == c.Fails {
			t.Errorf("dpop resource %s: %+v %v", c.Reason, p, err)
		}
	}
	for _, c := range v.Certificates {
		der, _ := base64.StdEncoding.DecodeString(c.DERBase64)
		cert, err := x509.ParseCertificate(der)
		if err != nil {
			t.Fatal(err)
		}
		fromHeader := identityprovider.CertificateFromHeader(c.ClientCertHeader)
		if fromHeader == nil || identityprovider.CertificateThumbprint(cert) != c.X5t || identityprovider.CertificateThumbprint(fromHeader) != c.X5t {
			t.Errorf("thumbprint of %s", c.SubjectDN)
		}
		if !identityprovider.SubjectMatches(cert, c.SubjectDN) {
			t.Errorf("subject %s: %s", c.SubjectDN, cert.Subject)
		}
		if identityprovider.SubjectMatches(cert, c.SubjectDN+",C=BR") {
			t.Errorf("subject %s matched with an extra attribute", c.SubjectDN)
		}
	}
	for _, c := range v.ResourceMetadataURLs {
		if got := identityprovider.ProtectedResourceMetadataURL(c.Resource); got != c.Metadata {
			t.Errorf("resource %s: %s", c.Resource, got)
		}
	}
	for _, c := range v.AuthorizationServerMetadataURLs {
		if identityprovider.AuthorizationServerMetadataURL(c.Issuer) != c.OAuth || identityprovider.OpenIDConfigurationURL(c.Issuer) != c.OpenID {
			t.Errorf("issuer %s", c.Issuer)
		}
	}
	if len(v.DPoPToken) == 0 || len(v.Certificates) == 0 {
		t.Fatal("no vectors")
	}
}
