package saml_test

import (
	"testing"

	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/saml"
)

func TestConformance(t *testing.T) {
	var v struct {
		Requests []struct {
			Reason, XML, SAMLRequest string
			Fields                   struct {
				ID, Issuer, Destination, NameIDFormat string
				AssertionConsumerServiceURL           *string `json:"assertionConsumerServiceUrl"`
				AssertionConsumerServiceIndex         *int
				ForceAuthn, IsPassive                 bool
			}
		}
		SPCertificate string `json:"spCertificate"`
		Signatures    []struct {
			Reason, Query string
			Fails         bool
		}
	}
	conformance.Load(t, "saml", &v)
	for _, c := range v.Requests {
		xml, err := saml.Inflate(c.SAMLRequest)
		if err != nil || xml != c.XML {
			t.Errorf("%s: inflate %v", c.Reason, err)
			continue
		}
		r, err := saml.ParseAuthnRequest(xml)
		f := c.Fields
		acs := ""
		if f.AssertionConsumerServiceURL != nil {
			acs = *f.AssertionConsumerServiceURL
		}
		if err != nil || r.ID != f.ID || r.Issuer != f.Issuer || r.Destination != f.Destination || r.NameIDFormat != f.NameIDFormat ||
			r.AssertionConsumerServiceURL != acs || r.ForceAuthn != f.ForceAuthn || r.IsPassive != f.IsPassive ||
			(r.AssertionConsumerServiceIndex == nil) != (f.AssertionConsumerServiceIndex == nil) ||
			(f.AssertionConsumerServiceIndex != nil && *r.AssertionConsumerServiceIndex != *f.AssertionConsumerServiceIndex) {
			t.Errorf("%s: %+v %v", c.Reason, r, err)
		}
	}
	for _, c := range v.Signatures {
		if saml.VerifyRedirectSignature(c.Query, v.SPCertificate) == c.Fails {
			t.Errorf("signature %s", c.Reason)
		}
	}
	if _, err := saml.ParseAuthnRequest(`<x/>`); err == nil {
		t.Error("not an AuthnRequest was read")
	}
	if len(v.Signatures) == 0 || len(v.Requests) == 0 {
		t.Fatal("no vectors")
	}
}
