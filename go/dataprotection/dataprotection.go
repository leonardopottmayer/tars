// Package dataprotection encrypts secrets at rest as spec/protected-data.md says: AES-256-GCM, bound to a context,
// with versioned keys, written as {version}.{base64(nonce ‖ ciphertext ‖ tag)}; the format of .NET and Node.
package dataprotection

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
)

const (
	nonceSize = 12
	tagSize   = 16
)

// ErrUnprotect wraps every reason a value can't be unprotected.
var ErrUnprotect = errors.New("dataprotection: can't unprotect")

// Protector protects and unprotects values with a key ring.
type Protector struct {
	keys   map[string]cipher.AEAD
	active string
}

// New is a protector over keys (version label → base64 of 32 bytes); active names the key new values use.
func New(keys map[string]string, active string) (*Protector, error) {
	p := &Protector{keys: map[string]cipher.AEAD{}, active: active}
	for v, material := range keys {
		if v == "" || strings.Contains(v, ".") {
			return nil, fmt.Errorf("dataprotection: key version %q can't be empty or contain '.'", v)
		}
		k, err := base64.StdEncoding.Strict().DecodeString(material)
		if err != nil || len(k) != 32 {
			return nil, fmt.Errorf("dataprotection: key %q must be 32 bytes of base64", v)
		}
		block, _ := aes.NewCipher(k)
		p.keys[v], _ = cipher.NewGCM(block)
	}
	if _, ok := p.keys[active]; !ok {
		return nil, fmt.Errorf("dataprotection: the active key version %q is not among the keys", active)
	}
	return p, nil
}

// Protect encrypts plaintext bound to context ("" for none) with the active key.
func (p *Protector) Protect(plaintext, context string) string {
	nonce := make([]byte, nonceSize)
	_, _ = rand.Read(nonce)
	sealed := p.keys[p.active].Seal(nonce, nonce, []byte(plaintext), []byte(context))
	return p.active + "." + base64.StdEncoding.EncodeToString(sealed)
}

// Unprotect decrypts value with the key its prefix names; it fails, never returning a partial value, on a missing
// prefix, an unknown version, bad base64, a short payload, or a tag that doesn't verify.
func (p *Protector) Unprotect(value, context string) (string, error) {
	version, body, ok := strings.Cut(value, ".")
	if !ok || version == "" {
		return "", fmt.Errorf("%w: missing key-version prefix", ErrUnprotect)
	}
	aead, ok := p.keys[version]
	if !ok {
		return "", fmt.Errorf("%w: key version %q is not configured", ErrUnprotect, version)
	}
	payload, err := base64.StdEncoding.Strict().DecodeString(body)
	if err != nil {
		return "", fmt.Errorf("%w: payload is not valid base64", ErrUnprotect)
	}
	if len(payload) < nonceSize+tagSize {
		return "", fmt.Errorf("%w: payload is too short", ErrUnprotect)
	}
	plain, err := aead.Open(nil, payload[:nonceSize], payload[nonceSize:], []byte(context))
	if err != nil {
		return "", fmt.Errorf("%w: wrong key, wrong context or tampered value", ErrUnprotect)
	}
	return string(plain), nil
}
