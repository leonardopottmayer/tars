package signatures

import (
	"crypto/x509"
	"encoding/asn1"
	"errors"
)

// Go's x509 reads RSA keys only under the rsaEncryption OID; RFC 9421's test keys use id-RSASSA-PSS
// (1.2.840.113549.1.1.10). Both wrap the same PKCS#1 key, so unwrap it by hand.

type pkcs8 struct {
	Version    int
	Algorithm  asn1.RawValue
	PrivateKey []byte
}

type spki struct {
	Algorithm asn1.RawValue
	PublicKey asn1.BitString
}

var errNotAKey = errors.New("signatures: not a supported PEM key")

func parsePSSPrivateKey(der []byte) (any, error) {
	var p pkcs8
	if _, err := asn1.Unmarshal(der, &p); err != nil {
		return nil, errNotAKey
	}
	k, err := x509.ParsePKCS1PrivateKey(p.PrivateKey)
	if err != nil {
		return nil, errNotAKey
	}
	return k, nil
}

func parsePSSPublicKey(der []byte) (any, error) {
	var s spki
	if _, err := asn1.Unmarshal(der, &s); err != nil {
		return nil, errNotAKey
	}
	k, err := x509.ParsePKCS1PublicKey(s.PublicKey.Bytes)
	if err != nil {
		return nil, errNotAKey
	}
	return k, nil
}
