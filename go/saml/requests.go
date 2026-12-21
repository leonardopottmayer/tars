// Package saml is the SAML 2.0 identity provider of spec/saml.md (IdentityProvider), on top of the OpenID Connect
// provider, and the reading of the AuthnRequests it receives: the HTTP-Redirect inflation, the request's fields, and
// the redirect binding's signature. XML signatures go through the XMLSigner port (saml/xmldsig is the adapter).
package saml

import (
	"bytes"
	"compress/flate"
	"crypto"
	"crypto/ecdsa"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"encoding/xml"
	"errors"
	"io"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The signature algorithms accepted; rsa-sha1 is refused.
const (
	RSASHA256   = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"
	ECDSASHA256 = "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"
)

const (
	protocolNS  = "urn:oasis:names:tc:SAML:2.0:protocol"
	assertionNS = "urn:oasis:names:tc:SAML:2.0:assertion"
	// Far above any real AuthnRequest; stops a deflate bomb.
	maxXMLBytes = 64 * 1024
)

// AuthnRequest is what an identity provider reads from a request.
type AuthnRequest struct {
	ID, Issuer                    string
	Destination                   string
	AssertionConsumerServiceURL   string
	AssertionConsumerServiceIndex *int
	ForceAuthn, IsPassive         bool
	NameIDFormat                  string
	IssueInstant                  time.Time
}

// Inflate reads an HTTP-Redirect SAMLRequest (base64 of raw deflate), already URL-decoded.
func Inflate(samlRequest string) (string, error) {
	b, err := base64.StdEncoding.DecodeString(samlRequest)
	if err != nil {
		return "", err
	}
	out, err := io.ReadAll(io.LimitReader(flate.NewReader(bytes.NewReader(b)), maxXMLBytes+1))
	if err != nil {
		return "", err
	}
	if len(out) > maxXMLBytes {
		return "", errors.New("saml: the request is too large")
	}
	return string(out), nil
}

// Decode reads an HTTP-POST SAMLRequest (plain base64).
func Decode(samlRequest string) (string, error) {
	b, err := base64.StdEncoding.DecodeString(samlRequest)
	if err != nil {
		return "", err
	}
	if len(b) > maxXMLBytes {
		return "", errors.New("saml: the request is too large")
	}
	return string(b), nil
}

type authnXML struct {
	XMLName      xml.Name
	ID           string  `xml:"ID,attr"`
	Version      string  `xml:"Version,attr"`
	IssueInstant string  `xml:"IssueInstant,attr"`
	Destination  string  `xml:"Destination,attr"`
	ACSURL       string  `xml:"AssertionConsumerServiceURL,attr"`
	ACSIndex     *string `xml:"AssertionConsumerServiceIndex,attr"`
	ForceAuthn   string  `xml:"ForceAuthn,attr"`
	IsPassive    string  `xml:"IsPassive,attr"`
	Issuer       []struct {
		XMLName xml.Name
		Value   string `xml:",chardata"`
	} `xml:"Issuer"`
	NameIDPolicy []struct {
		XMLName xml.Name
		Format  string `xml:"Format,attr"`
	} `xml:"NameIDPolicy"`
}

var digitsOnly = regexp.MustCompile(`^\d+$`)

// ParseAuthnRequest reads an AuthnRequest's fields; it fails on anything that is not a SAML 2.0 AuthnRequest with an
// ID, an Issuer and an IssueInstant.
func ParseAuthnRequest(doc string) (*AuthnRequest, error) {
	var x authnXML
	dec := xml.NewDecoder(strings.NewReader(doc))
	if err := dec.Decode(&x); err != nil {
		return nil, err
	}
	if x.XMLName.Space != protocolNS || x.XMLName.Local != "AuthnRequest" || x.Version != "2.0" {
		return nil, errors.New("saml: not a SAML 2.0 AuthnRequest")
	}
	r := &AuthnRequest{ID: x.ID, Destination: x.Destination, AssertionConsumerServiceURL: x.ACSURL,
		ForceAuthn: x.ForceAuthn == "true" || x.ForceAuthn == "1", IsPassive: x.IsPassive == "true" || x.IsPassive == "1"}
	for _, i := range x.Issuer {
		if i.XMLName.Space == assertionNS {
			r.Issuer = strings.TrimSpace(i.Value)
		}
	}
	for _, p := range x.NameIDPolicy {
		if p.XMLName.Space == protocolNS {
			r.NameIDFormat = p.Format
		}
	}
	if r.ID == "" || r.Issuer == "" || x.IssueInstant == "" {
		return nil, errors.New("saml: the request needs an ID, an Issuer and an IssueInstant")
	}
	if x.ACSIndex != nil {
		if !digitsOnly.MatchString(*x.ACSIndex) {
			return nil, errors.New("saml: AssertionConsumerServiceIndex is not a number")
		}
		n, _ := strconv.Atoi(*x.ACSIndex)
		r.AssertionConsumerServiceIndex = &n
	}
	t, err := time.Parse(time.RFC3339Nano, x.IssueInstant)
	if err != nil {
		return nil, errors.New("saml: IssueInstant is not a time")
	}
	r.IssueInstant = t
	return r, nil
}

// VerifyRedirectSignature checks an HTTP-Redirect request's signature over the query as sent (its own encoding),
// SAMLRequest, RelayState when present, then SigAlg; rsa-sha256 or ecdsa-sha256 (DER) only.
func VerifyRedirectSignature(rawQuery, certificatePEM string) bool {
	raw := map[string]*string{}
	for _, part := range strings.Split(strings.TrimPrefix(rawQuery, "?"), "&") {
		k, v, hasValue := strings.Cut(part, "=")
		if _, dup := raw[k]; dup || !hasValue {
			raw[k] = nil
			continue
		}
		raw[k] = &v
	}
	request, sigAlg, signature := raw["SAMLRequest"], raw["SigAlg"], raw["Signature"]
	if request == nil || sigAlg == nil || signature == nil || *request == "" || *sigAlg == "" || *signature == "" {
		return false
	}
	alg, err := url.QueryUnescape(*sigAlg)
	if err != nil || (alg != RSASHA256 && alg != ECDSASHA256) {
		return false
	}
	signed := "SAMLRequest=" + *request
	if relay, ok := raw["RelayState"]; ok {
		if relay == nil {
			return false
		}
		signed += "&RelayState=" + *relay
	}
	signed += "&SigAlg=" + *sigAlg
	sigText, err := url.QueryUnescape(*signature)
	if err != nil {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(sigText)
	if err != nil {
		return false
	}
	block, _ := pem.Decode([]byte(certificatePEM))
	if block == nil {
		return false
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return false
	}
	h := sha256.Sum256([]byte(signed))
	switch k := cert.PublicKey.(type) {
	case *rsa.PublicKey:
		return alg == RSASHA256 && rsa.VerifyPKCS1v15(k, crypto.SHA256, h[:], sig) == nil
	case *ecdsa.PublicKey:
		return alg == ECDSASHA256 && ecdsa.VerifyASN1(k, h[:], sig)
	}
	return false
}
