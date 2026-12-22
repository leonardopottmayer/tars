// Package webhooks sends and receives webhooks as spec/webhooks.md defines them: Standard Webhooks (v1 HMAC, v2a
// Ed25519) and the RFC 9421 webhook profile, a dispatcher with the spec's retry schedule, and a receiver that drops
// duplicates.
package webhooks

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/httpsignatures"
	"github.com/leonardopottmayer/tars/go/signatures"
)

// The headers webhooks carry.
const (
	HeaderID             = "webhook-id"
	HeaderTimestamp      = "webhook-timestamp"
	HeaderSignature      = "webhook-signature"
	HeaderContentDigest  = "content-digest"
	HeaderSignatureInput = "signature-input"
	HeaderHTTPSignature  = "signature"
)

// The error codes of a rejected webhook (both 401).
const (
	CodeInvalidSignature    = "Tars.Webhooks.InvalidSignature"
	CodeTimestampOutOfRange = "Tars.Webhooks.TimestampOutOfRange"
)

// DefaultTolerance is how far a timestamp may be from now.
const DefaultTolerance = 5 * time.Minute

func errInvalidSignature() error {
	return core.NewUnauthorized(CodeInvalidSignature, "The webhook signature is missing or not valid.")
}

func errTimestampOutOfRange() error {
	return core.NewUnauthorized(CodeTimestampOutOfRange, "The webhook timestamp is outside the tolerance.")
}

// Header is one header field, in order.
type Header = [2]string

// Outgoing is a webhook to sign.
type Outgoing struct {
	ID          string
	Timestamp   time.Time
	URL         string
	Body        []byte
	ContentType string // default application/json
}

// Incoming is a received webhook: the body as received, byte for byte.
type Incoming struct {
	Method, URL string
	Headers     []Header
	Body        []byte
}

func header(hs []Header, name string) (string, bool) {
	var values []string
	for _, h := range hs {
		if strings.EqualFold(h[0], name) {
			values = append(values, h[1])
		}
	}
	return strings.Join(values, ", "), len(values) > 0
}

var base64Text = regexp.MustCompile(`^[A-Za-z0-9+/]*={0,2}$`)

// DER prefixes that wrap a raw Ed25519 seed into PKCS#8 and a raw public key into SubjectPublicKeyInfo.
var (
	pkcs8Prefix = []byte{0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20}
	spkiPrefix  = []byte{0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00}
)

func pemOf(label string, prefix, raw []byte) string {
	return string(pem.EncodeToMemory(&pem.Block{Type: label, Bytes: append(append([]byte{}, prefix...), raw...)}))
}

type standardKey struct {
	version string // v1 or v2a
	key     signatures.Key
}

func parseStandardKey(k string) (standardKey, error) {
	prefix, material, ok := strings.Cut(k, "_")
	var raw []byte
	if ok && base64Text.MatchString(material) {
		raw, _ = base64.StdEncoding.DecodeString(material)
	}
	switch {
	case ok && prefix == "whsec" && len(raw) >= 24 && len(raw) <= 64:
		return standardKey{"v1", signatures.Key{ID: k, Algorithm: "hmac-sha256", Secret: raw}}, nil
	case ok && prefix == "whsk" && len(raw) == 32:
		return standardKey{"v2a", signatures.Key{ID: k, Algorithm: "ed25519", PrivateKeyPEM: pemOf("PRIVATE KEY", pkcs8Prefix, raw)}}, nil
	case ok && prefix == "whpk" && len(raw) == 32:
		return standardKey{"v2a", signatures.Key{ID: k, Algorithm: "ed25519", PublicKeyPEM: pemOf("PUBLIC KEY", spkiPrefix, raw)}}, nil
	}
	return standardKey{}, errors.New("webhooks: a Standard Webhooks key is whsec_ (24 to 64 bytes), whsk_ or whpk_ (32 bytes), in base64")
}

func content(id string, ts int64, body []byte, endpointID string) []byte {
	prefix := id + "." + strconv.FormatInt(ts, 10) + "."
	if endpointID != "" {
		prefix = endpointID + "." + prefix
	}
	return append([]byte(prefix), body...)
}

func sha(b []byte) []byte { h := sha256.Sum256(b); return h[:] }

// StandardKeys are the keys of a Standard Webhooks endpoint; v2a signs EndpointID too.
type StandardKeys struct {
	Keys       []string
	EndpointID string
}

// SignStandard signs w with every key (whsec_ → v1, whsk_ → v2a), as the webhook-* headers.
func SignStandard(w Outgoing, keys StandardKeys) ([]Header, error) {
	ts := w.Timestamp.Unix()
	var sigs []string
	for _, k := range keys.Keys {
		sk, err := parseStandardKey(k)
		if err != nil {
			return nil, err
		}
		if sk.key.PublicKeyPEM != "" {
			return nil, errors.New("webhooks: a whpk_ public key can't sign; sign with the whsk_ private key")
		}
		var sig []byte
		if sk.version == "v1" {
			sig, err = signatures.HMACSHA256.Sign(content(w.ID, ts, w.Body, ""), sk.key)
		} else {
			if keys.EndpointID == "" {
				return nil, errors.New("webhooks: v2a signs the endpoint id; set EndpointID")
			}
			sig, err = signatures.Ed25519.Sign(sha(content(w.ID, ts, w.Body, keys.EndpointID)), sk.key)
		}
		if err != nil {
			return nil, err
		}
		sigs = append(sigs, sk.version+","+base64.StdEncoding.EncodeToString(sig))
	}
	return []Header{{HeaderID, w.ID}, {HeaderTimestamp, strconv.FormatInt(ts, 10)}, {HeaderSignature, strings.Join(sigs, " ")}}, nil
}

// StandardVerifier checks Standard Webhooks signatures.
type StandardVerifier struct {
	Tolerance time.Duration // default DefaultTolerance
	Now       func() time.Time
}

var digits = regexp.MustCompile(`^\d+$`)

// Verify returns nil when one signature verifies with one trusted key, else a 401 *core.Error.
func (v StandardVerifier) Verify(w Incoming, trusted StandardKeys) error {
	id, _ := header(w.Headers, HeaderID)
	tsText, _ := header(w.Headers, HeaderTimestamp)
	sigs, hasSigs := header(w.Headers, HeaderSignature)
	if id == "" || !hasSigs || !digits.MatchString(tsText) {
		return errInvalidSignature()
	}
	ts, err := strconv.ParseInt(tsText, 10, 64)
	if err != nil {
		return errInvalidSignature()
	}
	now, tol := nowOf(v.Now), toleranceOf(v.Tolerance)
	if d := now.Unix() - ts; d > tol || -d > tol {
		return errTimestampOutOfRange()
	}
	var keys []standardKey
	for _, k := range trusted.Keys {
		sk, err := parseStandardKey(k)
		if err != nil {
			return err
		}
		keys = append(keys, sk)
	}
	for _, candidate := range strings.Fields(sigs) {
		version, enc, ok := strings.Cut(candidate, ",")
		if !ok || !base64Text.MatchString(enc) {
			continue
		}
		sig, err := base64.StdEncoding.DecodeString(enc)
		if err != nil {
			continue
		}
		for _, k := range keys {
			if k.version != version {
				continue
			}
			if version == "v1" && signatures.HMACSHA256.Verify(content(id, ts, w.Body, ""), sig, k.key) {
				return nil
			}
			if version == "v2a" && trusted.EndpointID != "" && signatures.Ed25519.Verify(sha(content(id, ts, w.Body, trusted.EndpointID)), sig, k.key) {
				return nil
			}
		}
	}
	return errInvalidSignature()
}

func nowOf(now func() time.Time) time.Time {
	if now == nil {
		return time.Now()
	}
	return now()
}

func toleranceOf(t time.Duration) int64 {
	if t == 0 {
		t = DefaultTolerance
	}
	return int64(t / time.Second)
}

// Profile is the RFC 9421 webhook profile: what is covered, the label and tag, the digest.
type Profile struct {
	Label, Tag, DigestAlgorithm string
	Components                  []string
}

// DefaultProfile is the profile of spec/webhooks.md.
var DefaultProfile = Profile{
	Label: "webhook", Tag: "tars-webhook", DigestAlgorithm: "sha-256",
	Components: []string{`"@method"`, `"@authority"`, `"@path"`, `"@query"`, `"content-type"`, `"content-digest"`, `"webhook-id"`},
}

// HTTPSigner signs webhooks with the RFC 9421 profile.
type HTTPSigner struct {
	Signer  httpsignatures.Signer
	Profile *Profile // default DefaultProfile
}

func profileOf(p *Profile) Profile {
	if p == nil {
		return DefaultProfile
	}
	return *p
}

// Sign returns content-digest, webhook-id, webhook-timestamp, signature-input and signature.
func (s HTTPSigner) Sign(w Outgoing, key signatures.Key) ([]Header, error) {
	p := profileOf(s.Profile)
	created := w.Timestamp.Unix()
	digest, err := httpsignatures.ContentDigest(p.DigestAlgorithm, w.Body)
	if err != nil {
		return nil, err
	}
	hs := []Header{{HeaderContentDigest, digest}, {HeaderID, w.ID}, {HeaderTimestamp, strconv.FormatInt(created, 10)}}
	ct := w.ContentType
	if ct == "" {
		ct = "application/json"
	}
	m := httpsignatures.Message{Method: "POST", TargetURI: w.URL, Headers: append([][2]string{{"content-type", ct}}, hs...)}
	signed, err := s.Signer.Sign(m, httpsignatures.Input{Label: p.Label, Components: p.Components, Params: []httpsignatures.Param{
		{Name: "created", Value: created}, {Name: "keyid", Value: key.ID}, {Name: "alg", Value: key.Algorithm}, {Name: "tag", Value: p.Tag},
	}}, key)
	if err != nil {
		return nil, err
	}
	return append(hs, Header{HeaderSignatureInput, signed.SignatureInput}, Header{HeaderHTTPSignature, signed.Signature}), nil
}

// HTTPVerifier checks webhooks signed with the RFC 9421 profile.
type HTTPVerifier struct {
	Verifier  httpsignatures.Verifier
	Keys      signatures.KeyResolver
	Profile   *Profile
	Tolerance time.Duration
}

// Verify returns nil when the signature is valid, else a 401 *core.Error; trusted, when set, replaces Keys.
func (v HTTPVerifier) Verify(ctx context.Context, w Incoming, trusted signatures.KeyResolver) error {
	p := profileOf(v.Profile)
	keys := v.Keys
	if trusted != nil {
		keys = trusted
	}
	res, err := v.Verifier.Verify(ctx, httpsignatures.Message{Method: w.Method, TargetURI: w.URL, Headers: w.Headers}, w.Body,
		httpsignatures.Policy{Label: p.Label, RequiredComponents: p.Components, Tolerance: v.Tolerance, Keys: keys})
	if err != nil {
		return err
	}
	switch res.Outcome {
	case httpsignatures.Valid:
		return nil
	case httpsignatures.OutOfTime:
		return errTimestampOutOfRange()
	}
	return errInvalidSignature()
}

// ProtectionContext is the data-protection context of an endpoint's secret.
func ProtectionContext(endpointID string) string { return "tars.webhooks." + endpointID }

// NewStandardSecret is a new whsec_ secret of 32 random bytes.
func NewStandardSecret() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return "whsec_" + base64.StdEncoding.EncodeToString(b)
}
