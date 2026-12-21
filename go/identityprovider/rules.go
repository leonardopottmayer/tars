// Package identityprovider is the OAuth 2.1 authorization server and OpenID Connect provider of
// spec/identity-provider.md (Provider), and its checkable rules: PKCE, redirect URI matching, Client ID Metadata
// Document URLs, device flow user codes, DPoP proofs, certificate-bound tokens and the metadata URLs.
package identityprovider

import (
	"crypto"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"
)

var b64 = base64.RawURLEncoding

func sha(b []byte) []byte { h := sha256.Sum256(b); return h[:] }

var verifierPattern = regexp.MustCompile(`^[A-Za-z0-9\-._~]{43,128}$`)

// IsValidPKCEVerifier: 43 to 128 characters of A-Z a-z 0-9 - . _ ~.
func IsValidPKCEVerifier(v string) bool { return verifierPattern.MatchString(v) }

// PKCEChallenge is BASE64URL(SHA-256(verifier)), the S256 method.
func PKCEChallenge(verifier string) string { return b64.EncodeToString(sha([]byte(verifier))) }

// VerifyPKCE reports whether the verifier is valid and answers the challenge.
func VerifyPKCE(verifier, challenge string) bool {
	return IsValidPKCEVerifier(verifier) && subtle.ConstantTimeCompare([]byte(PKCEChallenge(verifier)), []byte(challenge)) == 1
}

func loopback(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" {
		return nil
	}
	ip := net.ParseIP(u.Hostname())
	if ip == nil || !ip.IsLoopback() {
		return nil
	}
	return u
}

// RedirectURIMatches: the exact string, the port ignored only on loopback IP literals (RFC 8252, section 7.3).
func RedirectURIMatches(registered, requested string) bool {
	if registered == requested {
		return true
	}
	r, q := loopback(registered), loopback(requested)
	if r == nil || q == nil || r.Hostname() != q.Hostname() {
		return false
	}
	strip := func(raw string, u *url.URL) string {
		if u.Port() == "" {
			return raw
		}
		return strings.Replace(raw, ":"+u.Port(), "", 1)
	}
	return strip(registered, r) == strip(requested, q)
}

// IsRegistrableRedirectURI: https, loopback http, or a private-use scheme with a dot; no fragment or wildcard.
func IsRegistrableRedirectURI(uri string) bool {
	if strings.ContainsAny(uri, "#*") {
		return false
	}
	u, err := url.Parse(uri)
	if err != nil || u.Scheme == "" {
		return false
	}
	switch u.Scheme {
	case "https":
		return u.Host != ""
	case "http":
		return loopback(uri) != nil
	}
	return strings.Contains(u.Scheme, ".")
}

// IsMetadataDocumentClientID: a client_id that is an https URL names a Client ID Metadata Document.
func IsMetadataDocumentClientID(clientID string) bool { return strings.HasPrefix(clientID, "https://") }

// IsValidClientIDMetadataURL: absolute https, a path other than /, no fragment, user info, dot segments or port, at
// most 2048 characters.
func IsValidClientIDMetadataURL(raw string) bool {
	if len(raw) > 2048 || !strings.HasPrefix(raw, "https://") || strings.Contains(raw, "#") {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Port() != "" {
		return false
	}
	rest := raw[len("https://"):]
	if i := strings.IndexAny(rest, "/?"); i >= 0 {
		if strings.Contains(rest[:i], "@") {
			return false
		}
		rest = rest[i:]
	} else {
		return false
	}
	path, _, _ := strings.Cut(rest, "?")
	if len(path) <= 1 {
		return false
	}
	return !slices.ContainsFunc(strings.Split(path, "/"), func(s string) bool { return s == "." || s == ".." })
}

// DeviceCodeAlphabet is RFC 8628's: no vowels, 8 characters.
const DeviceCodeAlphabet = "BCDFGHJKLMNPQRSTVWXZ"

// NewDeviceUserCode is 8 random characters of the alphabet.
func NewDeviceUserCode() string {
	b := make([]byte, 8)
	for i := range b {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(DeviceCodeAlphabet))))
		b[i] = DeviceCodeAlphabet[n.Int64()]
	}
	return string(b)
}

// DisplayDeviceUserCode shows XXXX-XXXX.
func DisplayDeviceUserCode(code string) string {
	if len(code) != 8 {
		return code
	}
	return code[:4] + "-" + code[4:]
}

// NormalizeDeviceUserCode upper-cases what the user typed and drops what is not in the alphabet.
func NormalizeDeviceUserCode(input string) string {
	var b strings.Builder
	for _, c := range strings.ToUpper(input) {
		if strings.ContainsRune(DeviceCodeAlphabet, c) {
			b.WriteRune(c)
		}
	}
	return b.String()
}

// DPoPRequest is what a proof is checked against.
type DPoPRequest struct {
	Method, URL string
	Now         time.Time
	Lifetime    time.Duration // default 60 s
	AccessToken string        // set at a resource: the proof's ath must be its hash
}

// DPoPProof is a verified proof: the key's thumbprint (cnf.jkt) and the jti the caller checks for replay.
type DPoPProof struct{ JKT, JTI string }

// htu is compared without query and fragment; scheme and host case-insensitively.
func target(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() {
		return "", false
	}
	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host) + path, true
}

// VerifyDPoP checks a DPoP proof (RFC 9449): typ dpop+jwt, ES256, a public jwk that verifies it, htm, htu, iat
// within the lifetime, and ath with an access token. The jti replay check is the caller's.
func VerifyDPoP(proof string, r DPoPRequest) (DPoPProof, error) {
	fail := func(format string, a ...any) (DPoPProof, error) {
		return DPoPProof{}, fmt.Errorf("identityprovider: "+format, a...)
	}
	jws, err := jose.ParseSigned(proof, []jose.SignatureAlgorithm{jose.ES256})
	if err != nil || len(jws.Signatures) != 1 {
		return fail("the DPoP proof is not an ES256 JWT")
	}
	h := jws.Signatures[0].Protected
	if typ, _ := h.ExtraHeaders["typ"].(string); typ != "dpop+jwt" {
		return fail("the DPoP proof's typ is not dpop+jwt")
	}
	if h.JSONWebKey == nil {
		return fail("the DPoP proof has no jwk")
	}
	if !h.JSONWebKey.IsPublic() {
		return fail("the DPoP proof's jwk holds a private key")
	}
	payload, err := jws.Verify(h.JSONWebKey)
	if err != nil {
		return fail("the DPoP proof's signature does not verify with its jwk")
	}
	var c struct {
		JTI, HTM, HTU, ATH string
		IAT                *float64
	}
	if err := json.Unmarshal(payload, &c); err != nil {
		return fail("the DPoP proof's claims are not JSON")
	}
	if c.JTI == "" {
		return fail("the DPoP proof has no jti")
	}
	if c.HTM != r.Method {
		return fail("the DPoP proof's htm is not the request's method")
	}
	if a, ok := target(c.HTU); !ok {
		return fail("the DPoP proof's htu is not a URL")
	} else if b, _ := target(r.URL); a != b {
		return fail("the DPoP proof's htu is not the request's URL")
	}
	life := r.Lifetime
	if life == 0 {
		life = time.Minute
	}
	now := r.Now
	if now.IsZero() {
		now = time.Now()
	}
	if c.IAT == nil || absDiff(now.Unix(), int64(*c.IAT)) > int64(life/time.Second) {
		return fail("the DPoP proof's iat is outside the accepted window")
	}
	if r.AccessToken != "" && c.ATH != b64.EncodeToString(sha([]byte(r.AccessToken))) {
		return fail("the DPoP proof's ath is not the access token's hash")
	}
	tp, err := h.JSONWebKey.Thumbprint(crypto.SHA256)
	if err != nil {
		return DPoPProof{}, err
	}
	return DPoPProof{JKT: b64.EncodeToString(tp), JTI: c.JTI}, nil
}

func absDiff(a, b int64) int64 {
	if a > b {
		return a - b
	}
	return b - a
}

// ClientCertHeader is the RFC 9440 header a reverse proxy forwards the client certificate in.
const ClientCertHeader = "Client-Cert"

// CertificateThumbprint is BASE64URL(SHA-256(DER)): the x5t#S256 of a certificate-bound token.
func CertificateThumbprint(c *x509.Certificate) string { return b64.EncodeToString(sha(c.Raw)) }

// CertificateFromHeader reads a Client-Cert value (:base64:), or nil.
func CertificateFromHeader(v string) *x509.Certificate {
	if len(v) < 3 || v[0] != ':' || v[len(v)-1] != ':' {
		return nil
	}
	der, err := base64.StdEncoding.DecodeString(v[1 : len(v)-1])
	if err != nil {
		return nil
	}
	c, err := x509.ParseCertificate(der)
	if err != nil {
		return nil
	}
	return c
}

// RFC 4514, section 3, and the names certificates commonly carry.
var attributeOIDs = map[string]string{
	"CN": "2.5.4.3", "L": "2.5.4.7", "ST": "2.5.4.8", "O": "2.5.4.10", "OU": "2.5.4.11", "C": "2.5.4.6", "STREET": "2.5.4.9",
	"DC": "0.9.2342.19200300.100.1.25", "UID": "0.9.2342.19200300.100.1.1", "SERIALNUMBER": "2.5.4.5",
	"E": "1.2.840.113549.1.9.1", "EMAILADDRESS": "1.2.840.113549.1.9.1",
}

var oidPattern = regexp.MustCompile(`^[\d.]+$`)
var hexPair = regexp.MustCompile(`^[0-9a-fA-F]{2}$`)

// SubjectMatches reports whether the certificate's subject is dn (RFC 4514), attribute by attribute, values
// case-insensitively: order, escaping and spacing don't matter.
func SubjectMatches(c *x509.Certificate, dn string) bool {
	want, err := attributesOf(dn)
	if err != nil {
		return false
	}
	var got []string
	for _, a := range c.Subject.Names {
		got = append(got, a.Type.String()+"="+strings.ToUpper(strings.TrimSpace(fmt.Sprint(a.Value))))
	}
	slices.Sort(got)
	return slices.Equal(got, want)
}

func attributesOf(dn string) ([]string, error) {
	var (
		out      []string
		typ      strings.Builder
		value    []byte
		inValue  bool
		unknown  error
		finished = func() {
			name := strings.TrimSpace(typ.String())
			if name != "" && inValue {
				oid := name
				if !oidPattern.MatchString(name) {
					var ok bool
					if oid, ok = attributeOIDs[strings.ToUpper(name)]; !ok {
						unknown = errors.New("unknown attribute " + name)
					}
				}
				out = append(out, oid+"="+strings.ToUpper(strings.TrimSpace(string(value))))
			}
			typ.Reset()
			value, inValue = nil, false
		}
	)
	for i := 0; i < len(dn); i++ {
		c := dn[i]
		switch {
		case c == '\\' && i+1 < len(dn):
			var bs []byte
			if i+2 < len(dn) && hexPair.MatchString(dn[i+1:i+3]) {
				b, _ := hex.DecodeString(dn[i+1 : i+3])
				bs, i = b, i+2
			} else {
				bs, i = []byte{dn[i+1]}, i+1
			}
			if inValue {
				value = append(value, bs...)
			} else {
				typ.Write(bs)
			}
		case c == '=' && !inValue:
			inValue = true
		case c == '+' || c == ',' || c == ';':
			finished()
		case inValue:
			value = append(value, c)
		default:
			typ.WriteByte(c)
		}
	}
	finished()
	slices.Sort(out)
	return out, unknown
}

func inserted(raw, wellKnown string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Scheme + "://" + u.Host + wellKnown + strings.TrimSuffix(u.EscapedPath(), "/")
}

// AuthorizationServerMetadataURL is RFC 8414's: the well-known path inserted before the issuer's path.
func AuthorizationServerMetadataURL(issuer string) string {
	return inserted(issuer, "/.well-known/oauth-authorization-server")
}

// OpenIDConfigurationURL is OpenID Connect Discovery's: the well-known path appended to the issuer.
func OpenIDConfigurationURL(issuer string) string {
	return strings.TrimSuffix(issuer, "/") + "/.well-known/openid-configuration"
}

// ProtectedResourceMetadataURL is RFC 9728's.
func ProtectedResourceMetadataURL(resource string) string {
	return inserted(resource, "/.well-known/oauth-protected-resource")
}
