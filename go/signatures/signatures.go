// Package signatures holds the signature algorithms of spec/webhooks.md (hmac-sha256, ecdsa-p256-sha256,
// rsa-pss-sha512, ed25519), a catalog an application adds its own to, and trusted keys by id.
package signatures

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
)

// Key is a signing or verification key: a secret for HMAC, or PEM keys for the asymmetric algorithms. A private key
// also verifies.
type Key struct {
	ID            string
	Algorithm     string
	Secret        []byte
	PrivateKeyPEM string
	PublicKeyPEM  string
}

// Algorithm signs and verifies bytes.
type Algorithm interface {
	Name() string
	Sign(data []byte, k Key) ([]byte, error)
	Verify(data, sig []byte, k Key) bool
}

func privateKey(k Key) (any, error) {
	b, _ := pem.Decode([]byte(k.PrivateKeyPEM))
	if b == nil {
		return nil, fmt.Errorf("signatures: the key %q has no private key", k.ID)
	}
	if key, err := x509.ParsePKCS8PrivateKey(b.Bytes); err == nil {
		return key, nil
	}
	if key, err := x509.ParseECPrivateKey(b.Bytes); err == nil {
		return key, nil
	}
	if key, err := x509.ParsePKCS1PrivateKey(b.Bytes); err == nil {
		return key, nil
	}
	return parsePSSPrivateKey(b.Bytes)
}

func publicKey(k Key) (any, error) {
	if k.PublicKeyPEM == "" {
		priv, err := privateKey(k)
		if err != nil {
			return nil, err
		}
		return priv.(crypto.Signer).Public(), nil
	}
	b, _ := pem.Decode([]byte(k.PublicKeyPEM))
	if b == nil {
		return nil, fmt.Errorf("signatures: the key %q has no public key", k.ID)
	}
	if key, err := x509.ParsePKIXPublicKey(b.Bytes); err == nil {
		return key, nil
	}
	if key, err := x509.ParsePKCS1PublicKey(b.Bytes); err == nil {
		return key, nil
	}
	return parsePSSPublicKey(b.Bytes)
}

type hmacSHA256 struct{}

func (hmacSHA256) Name() string { return "hmac-sha256" }
func (hmacSHA256) Sign(data []byte, k Key) ([]byte, error) {
	if k.Secret == nil {
		return nil, fmt.Errorf("signatures: the key %q has no secret", k.ID)
	}
	m := hmac.New(sha256.New, k.Secret)
	m.Write(data)
	return m.Sum(nil), nil
}
func (a hmacSHA256) Verify(data, sig []byte, k Key) bool {
	want, err := a.Sign(data, k)
	return err == nil && hmac.Equal(want, sig)
}

type ecdsaP256 struct{}

func (ecdsaP256) Name() string { return "ecdsa-p256-sha256" }
func (ecdsaP256) Sign(data []byte, k Key) ([]byte, error) {
	key, err := privateKey(k)
	if err != nil {
		return nil, err
	}
	ec, ok := key.(*ecdsa.PrivateKey)
	if !ok || ec.Curve != elliptic.P256() {
		return nil, errors.New("signatures: ecdsa-p256-sha256 needs a P-256 key")
	}
	h := sha256.Sum256(data)
	r, s, err := ecdsa.Sign(rand.Reader, ec, h[:])
	if err != nil {
		return nil, err
	}
	out := make([]byte, 64) // r ‖ s, each 32 bytes big-endian (IEEE P1363, not DER)
	r.FillBytes(out[:32])
	s.FillBytes(out[32:])
	return out, nil
}
func (ecdsaP256) Verify(data, sig []byte, k Key) bool {
	key, err := publicKey(k)
	ec, ok := key.(*ecdsa.PublicKey)
	if err != nil || !ok || ec.Curve != elliptic.P256() || len(sig) != 64 {
		return false
	}
	h := sha256.Sum256(data)
	return ecdsa.Verify(ec, h[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

type rsaPSS struct{}

var pssOptions = &rsa.PSSOptions{SaltLength: 64, Hash: crypto.SHA512}

func (rsaPSS) Name() string { return "rsa-pss-sha512" }
func (rsaPSS) Sign(data []byte, k Key) ([]byte, error) {
	key, err := privateKey(k)
	if err != nil {
		return nil, err
	}
	rk, ok := key.(*rsa.PrivateKey)
	if !ok {
		return nil, errors.New("signatures: rsa-pss-sha512 needs an RSA key")
	}
	h := sha512.Sum512(data)
	return rsa.SignPSS(rand.Reader, rk, crypto.SHA512, h[:], pssOptions)
}
func (rsaPSS) Verify(data, sig []byte, k Key) bool {
	key, err := publicKey(k)
	rk, ok := key.(*rsa.PublicKey)
	if err != nil || !ok {
		return false
	}
	h := sha512.Sum512(data)
	return rsa.VerifyPSS(rk, crypto.SHA512, h[:], sig, pssOptions) == nil
}

type ed25519Alg struct{}

func (ed25519Alg) Name() string { return "ed25519" }
func (ed25519Alg) Sign(data []byte, k Key) ([]byte, error) {
	key, err := privateKey(k)
	if err != nil {
		return nil, err
	}
	ek, ok := key.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("signatures: ed25519 needs an Ed25519 key")
	}
	return ed25519.Sign(ek, data), nil
}
func (ed25519Alg) Verify(data, sig []byte, k Key) bool {
	key, err := publicKey(k)
	ek, ok := key.(ed25519.PublicKey)
	return err == nil && ok && ed25519.Verify(ek, data, sig)
}

// The four algorithms every implementation signs and verifies.
var (
	HMACSHA256      Algorithm = hmacSHA256{}
	ECDSAP256SHA256 Algorithm = ecdsaP256{}
	RSAPSSSHA512    Algorithm = rsaPSS{}
	Ed25519         Algorithm = ed25519Alg{}
)

// Catalog finds algorithms by name.
type Catalog map[string]Algorithm

// NewCatalog is the default algorithms plus extra (an extra with a default's name replaces it).
func NewCatalog(extra ...Algorithm) Catalog {
	c := Catalog{}
	for _, a := range append([]Algorithm{HMACSHA256, ECDSAP256SHA256, RSAPSSSHA512, Ed25519}, extra...) {
		c[a.Name()] = a
	}
	return c
}

// KeyResolver finds a trusted key by id; nil when it is not trusted.
type KeyResolver interface {
	Find(ctx context.Context, id string) (*Key, error)
}

// Keys is an in-memory KeyResolver.
type Keys []Key

func (ks Keys) Find(_ context.Context, id string) (*Key, error) {
	for _, k := range ks {
		if k.ID == id {
			return &k, nil
		}
	}
	return nil, nil
}
