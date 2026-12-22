// Package httpsignatures implements HTTP Message Signatures (RFC 9421) as spec/webhooks.md profiles them: the
// signature base and its derived components, Content-Digest (RFC 9530), a signer and a verifier over the algorithms
// of the signatures package.
package httpsignatures

import (
	"context"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/signatures"
)

// Message is the request or response a signature covers.
type Message struct {
	Method    string
	TargetURI string // absolute, as sent
	Status    int    // responses
	Headers   [][2]string
}

// Input is a signature's covered components and parameters (string or int64 values), in order.
type Input struct {
	Label      string
	Components []string // quoted: `"@method"`, `"content-digest"`
	Params     []Param
}

// Error is a message or input the signature base can't be built from.
type Error struct{ msg string }

func (e *Error) Error() string { return "httpsignatures: " + e.msg }

func fail(format string, a ...any) error { return &Error{fmt.Sprintf(format, a...)} }

func (in Input) param(name string) (any, bool) {
	for _, p := range in.Params {
		if p.Name == name {
			return p.Value, true
		}
	}
	return nil, false
}

// Serialize writes the input as signature-input holds it, without the label.
func (in Input) Serialize() string {
	var b strings.Builder
	b.WriteString("(" + strings.Join(in.Components, " ") + ")")
	for _, p := range in.Params {
		b.WriteString(writeParam(p))
	}
	return b.String()
}

// SignatureBase builds the signature base (RFC 9421, section 2.5).
func SignatureBase(m Message, in Input) (string, error) {
	var b strings.Builder
	seen := map[string]bool{}
	for _, c := range in.Components {
		if seen[c] {
			return "", fail("a component is covered twice")
		}
		seen[c] = true
		v, err := ComponentValue(m, c)
		if err != nil {
			return "", err
		}
		b.WriteString(c + ": " + v + "\n")
	}
	b.WriteString(`"@signature-params": ` + in.Serialize())
	s := b.String()
	for i := 0; i < len(s); i++ {
		if s[i] > 0x7f {
			return "", fail("the signature base is not ASCII")
		}
	}
	return s, nil
}

var component = regexp.MustCompile(`^"([^"]+)"(?:;name="([^"]*)")?$`)

// ComponentValue is the value of one covered component.
func ComponentValue(m Message, c string) (string, error) {
	match := component.FindStringSubmatch(c)
	if match == nil {
		return "", fail("the component %s uses a parameter Tars does not support (sf, key, bs, req, tr)", c)
	}
	name, hasParam := match[1], strings.Contains(c, ";name=")
	if hasParam && name != "@query-param" {
		return "", fail("only @query-param takes a name parameter")
	}
	switch name {
	case "@method":
		if m.Method == "" {
			return "", fail("the message has no method")
		}
		return m.Method, nil
	case "@target-uri", "@authority", "@scheme", "@request-target", "@path", "@query", "@query-param":
		t, err := parseTarget(m.TargetURI)
		if err != nil {
			return "", err
		}
		switch name {
		case "@target-uri":
			return t.uri, nil
		case "@authority":
			return t.authority, nil
		case "@scheme":
			return t.scheme, nil
		case "@request-target":
			return t.requestTarget, nil
		case "@path":
			return t.path, nil
		case "@query":
			return t.query, nil
		}
		if !hasParam {
			return "", fail("@query-param needs a name")
		}
		return queryParam(t.query, match[2])
	case "@status":
		if m.Status == 0 {
			return "", fail("the message has no status")
		}
		return strconv.Itoa(m.Status), nil
	}
	if strings.HasPrefix(name, "@") {
		return "", fail("unknown derived component %s", name)
	}
	var values []string
	for _, h := range m.Headers {
		if strings.EqualFold(h[0], name) {
			values = append(values, strings.Trim(h[1], " \t"))
		}
	}
	if len(values) == 0 {
		return "", fail("the message has no %s", name)
	}
	return strings.Join(values, ", "), nil
}

type target struct{ uri, scheme, authority, path, query, requestTarget string }

func parseTarget(uri string) (target, error) {
	if uri == "" {
		return target{}, fail("the message has no target URI")
	}
	u, err := url.Parse(uri)
	if err != nil || !u.IsAbs() || u.Host == "" {
		return target{}, fail("the target URI %s is not absolute", uri)
	}
	// Path and query as sent, not normalized.
	rest := uri[strings.Index(uri, "://")+3:]
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		rest = rest[i:]
	} else {
		rest = ""
	}
	if i := strings.IndexByte(rest, '#'); i >= 0 {
		rest = rest[:i]
	}
	path, query, hasQuery := strings.Cut(rest, "?")
	if path == "" {
		path = "/"
	}
	t := target{uri: uri, scheme: strings.ToLower(u.Scheme), path: path, query: "?" + query, requestTarget: path}
	if hasQuery {
		t.requestTarget += "?" + query
	}
	host, port := strings.ToLower(u.Hostname()), u.Port()
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port != "" && !(t.scheme == "https" && port == "443") && !(t.scheme == "http" && port == "80") {
		host += ":" + port
	}
	t.authority = host
	return t, nil
}

func formDecode(s string) string {
	s = strings.ReplaceAll(s, "+", " ")
	if d, err := url.PathUnescape(s); err == nil {
		return d
	}
	return s
}

func formEncode(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || strings.IndexByte("*-._", c) >= 0 {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func queryParam(query, name string) (string, error) {
	var found []string
	for _, pair := range strings.Split(strings.TrimPrefix(query, "?"), "&") {
		if pair == "" {
			continue
		}
		k, v, _ := strings.Cut(pair, "=")
		if formEncode(formDecode(k)) == name {
			found = append(found, formEncode(formDecode(v)))
		}
	}
	if len(found) != 1 {
		return "", fail("the query parameter %s appears %d times; it must appear once", name, len(found))
	}
	return found[0], nil
}

func digest(alg string, body []byte) []byte {
	switch alg {
	case "sha-256":
		h := sha256.Sum256(body)
		return h[:]
	case "sha-512":
		h := sha512.Sum512(body)
		return h[:]
	}
	return nil
}

// ContentDigest is the Content-Digest field (RFC 9530) of body: sha-256=:...: or sha-512=:...:.
func ContentDigest(alg string, body []byte) (string, error) {
	d := digest(alg, body)
	if d == nil {
		return "", fmt.Errorf("httpsignatures: the digest algorithm %q is not supported", alg)
	}
	return alg + "=:" + base64.StdEncoding.EncodeToString(d) + ":", nil
}

// ContentDigestMatches reports whether every supported digest of the field matches body (and at least one is).
func ContentDigestMatches(field string, body []byte) bool {
	members, err := ParseDictionary(field)
	if err != nil {
		return false
	}
	checked := false
	for alg, v := range members {
		want := digest(alg, body)
		if want == nil {
			continue
		}
		got, ok := v.([]byte)
		if !ok || subtle.ConstantTimeCompare(want, got) != 1 {
			return false
		}
		checked = true
	}
	return checked
}

// Signed is what signing adds to a message.
type Signed struct {
	SignatureInput, Signature, SignatureBase string
}

// Signer signs messages.
type Signer struct{ Algorithms signatures.Catalog }

// Sign signs m with key; an alg parameter must name the key's algorithm.
func (s Signer) Sign(m Message, in Input, key signatures.Key) (Signed, error) {
	if alg, ok := in.param("alg"); ok && alg != key.Algorithm {
		return Signed{}, fmt.Errorf("httpsignatures: the alg parameter %v is not the algorithm of the key %q (%s)", alg, key.ID, key.Algorithm)
	}
	base, err := SignatureBase(m, in)
	if err != nil {
		return Signed{}, err
	}
	a, ok := s.Algorithms[key.Algorithm]
	if !ok {
		return Signed{}, fmt.Errorf("httpsignatures: no algorithm %q is registered", key.Algorithm)
	}
	sig, err := a.Sign([]byte(base), key)
	if err != nil {
		return Signed{}, err
	}
	return Signed{in.Label + "=" + in.Serialize(), in.Label + "=:" + base64.StdEncoding.EncodeToString(sig) + ":", base}, nil
}

// Policy is what a verification requires.
type Policy struct {
	Label              string
	RequiredComponents []string
	Tolerance          time.Duration // default 5 min
	AllowedAlgorithms  []string      // empty: every registered one
	Keys               signatures.KeyResolver
}

// Outcome of a verification.
type Outcome string

const (
	Valid     Outcome = "valid"
	Invalid   Outcome = "invalid"
	OutOfTime Outcome = "out-of-time"
)

// Verification is the result, with the reason of a failure and the key of a success.
type Verification struct {
	Outcome Outcome
	Reason  string
	Key     *signatures.Key
}

// Verifier checks signatures.
type Verifier struct {
	Algorithms signatures.Catalog
	Now        func() time.Time
}

func header(m Message, name string) (string, bool) {
	var values []string
	for _, h := range m.Headers {
		if strings.EqualFold(h[0], name) {
			values = append(values, h[1])
		}
	}
	return strings.Join(values, ", "), len(values) > 0
}

// Verify follows spec/webhooks.md "Verifying": the label in both fields, a trusted key and its algorithm, the
// required components, created within the tolerance, expires, the content digest, and the signature.
func (v Verifier) Verify(ctx context.Context, m Message, body []byte, p Policy) (Verification, error) {
	invalid := func(format string, a ...any) (Verification, error) {
		return Verification{Outcome: Invalid, Reason: fmt.Sprintf(format, a...)}, nil
	}
	inputField, ok1 := header(m, "signature-input")
	sigField, ok2 := header(m, "signature")
	if !ok1 || !ok2 {
		return invalid("the signature-input or signature field is missing")
	}
	inputs, err := ParseDictionary(inputField)
	if err != nil {
		return invalid("signature-input is malformed: %v", err)
	}
	sigs, err := ParseDictionary(sigField)
	if err != nil {
		return invalid("signature is malformed: %v", err)
	}
	list, ok := inputs[p.Label].(InnerList)
	sig, ok2 := sigs[p.Label].([]byte)
	if !ok || !ok2 {
		return invalid("the label %q is not in both signature-input and signature", p.Label)
	}
	in := Input{Label: p.Label, Components: list.Items}
	for _, pr := range list.Params {
		switch pr.Value.(type) {
		case string, int64:
			in.Params = append(in.Params, pr)
		}
	}
	if p.Keys == nil {
		return Verification{}, errors.New("httpsignatures: no keys to verify with")
	}
	keyID, _ := in.param("keyid")
	id, _ := keyID.(string)
	if id == "" {
		return invalid("the keyid parameter is missing")
	}
	key, err := p.Keys.Find(ctx, id)
	if err != nil {
		return Verification{}, err
	}
	if key == nil {
		return invalid("the key is not trusted")
	}
	if alg, ok := in.param("alg"); ok && alg != key.Algorithm {
		return invalid("the alg parameter is not the key's algorithm")
	}
	if len(p.AllowedAlgorithms) > 0 && !slices.Contains(p.AllowedAlgorithms, key.Algorithm) {
		return invalid("the algorithm %q is not allowed", key.Algorithm)
	}
	alg, ok := v.Algorithms[key.Algorithm]
	if !ok {
		return invalid("the algorithm %q is not registered", key.Algorithm)
	}
	for _, c := range p.RequiredComponents {
		if !slices.Contains(in.Components, c) {
			return invalid("the component %s is required but not covered", c)
		}
	}
	created, ok := in.param("created")
	c, isInt := created.(int64)
	if !ok || !isInt {
		return invalid("the created parameter is missing")
	}
	tolerance := p.Tolerance
	if tolerance == 0 {
		tolerance = 5 * time.Minute
	}
	now := time.Now
	if v.Now != nil {
		now = v.Now
	}
	secs := now().Unix()
	if d := secs - c; d > int64(tolerance/time.Second) || -d > int64(tolerance/time.Second) {
		return Verification{Outcome: OutOfTime, Reason: "created is outside the tolerance"}, nil
	}
	if exp, ok := in.param("expires"); ok {
		if e, isInt := exp.(int64); isInt && secs >= e {
			return Verification{Outcome: OutOfTime, Reason: "the signature expired"}, nil
		}
	}
	if slices.Contains(in.Components, `"content-digest"`) {
		d, ok := header(m, "content-digest")
		if !ok || !ContentDigestMatches(d, body) {
			return invalid("the content digest does not match the body")
		}
	}
	base, err := SignatureBase(m, in)
	if err != nil {
		return invalid("%v", err)
	}
	if !alg.Verify([]byte(base), sig, *key) {
		return invalid("the signature does not verify")
	}
	return Verification{Outcome: Valid, Key: key}, nil
}
