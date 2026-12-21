// Package xmldsig is the XML signature adapter of the SAML identity provider, over github.com/russellhaering/goxmldsig:
// enveloped signatures, exclusive canonicalization, SHA-256 (spec/saml.md).
package xmldsig

import (
	"crypto"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"

	"github.com/beevik/etree"
	dsig "github.com/russellhaering/goxmldsig"
)

// Signer implements saml.XMLSigner.
type Signer struct {
	ctx *dsig.SigningContext
}

// New is a signer for the identity provider's certificate and key (PEM; RSA, or ECDSA when every SP takes it).
func New(certificatePEM, keyPEM string) (*Signer, error) {
	pair, err := tls.X509KeyPair([]byte(certificatePEM), []byte(keyPEM))
	if err != nil {
		return nil, err
	}
	key, ok := pair.PrivateKey.(crypto.Signer)
	if !ok {
		return nil, errors.New("xmldsig: the key cannot sign")
	}
	ctx, err := dsig.NewSigningContext(key, [][]byte{pair.Certificate[0]})
	if err != nil {
		return nil, err
	}
	ctx.Canonicalizer = dsig.MakeC14N10ExclusiveCanonicalizerWithPrefixList("")
	return &Signer{ctx}, nil
}

// Sign signs a standalone element by its ID and puts the signature right after its Issuer.
func (s *Signer) Sign(element string) (string, error) {
	doc := etree.NewDocument()
	if err := doc.ReadFromString(element); err != nil {
		return "", err
	}
	root := doc.Root()
	sig, err := s.ctx.ConstructSignature(root, true)
	if err != nil {
		return "", err
	}
	at := 0
	for i, c := range root.Child {
		if e, ok := c.(*etree.Element); ok && e.Tag == "Issuer" {
			at = i + 1
		}
	}
	root.InsertChildAt(at, sig)
	out := etree.NewDocument()
	out.SetRoot(root)
	return out.WriteToString()
}

// Verify checks the document's enveloped signature on its root element against the certificate.
func (s *Signer) Verify(document, certificatePEM string) bool {
	return Verify(document, certificatePEM)
}

// Verify checks the document's enveloped signature on its root element against the certificate (PEM).
func Verify(document, certificatePEM string) bool {
	block, _ := pem.Decode([]byte(certificatePEM))
	if block == nil {
		return false
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return false
	}
	doc := etree.NewDocument()
	if doc.ReadFromString(document) != nil || doc.Root() == nil {
		return false
	}
	ctx := dsig.NewDefaultValidationContext(&dsig.MemoryX509CertificateStore{Roots: []*x509.Certificate{cert}})
	_, err = ctx.Validate(doc.Root())
	return err == nil
}
