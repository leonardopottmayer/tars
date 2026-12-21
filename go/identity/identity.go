// Package identity issues the access tokens of spec/tokens.md (ES256 with a published JWKS and discovery, or HS256
// inside one service), refresh tokens with rotation and reuse detection, magic links, revocation, and the sign-in
// endpoints .NET and Node expose.
package identity

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

// The well-known paths, under the issuer's path.
const (
	JWKSPath      = "/.well-known/jwks.json"
	DiscoveryPath = "/.well-known/openid-configuration"
)

// AuthenticationResult is who signed in, with the claims to put in the token.
type AuthenticationResult struct {
	Subject        string
	Claims         map[string]any
	SessionVersion *int64 // sv, when sessions are versioned
}

// IssuedToken is an access token.
type IssuedToken struct {
	AccessToken, JTI string
	ExpiresAt        int64 // unix seconds
}

// SigningKey is an ES256 (P-256) key: the one with a private key signs, the others are published for rotation.
type SigningKey struct {
	KID                         string
	PrivateKeyPEM, PublicKeyPEM string
}

// IssuerOptions configure an Issuer.
type IssuerOptions struct {
	Issuer              string
	Audience            []string
	ClientID            string // default tars
	Keys                []SigningKey
	Secret              string        // HS256 instead of Keys: at least 32 bytes
	AccessTokenLifetime time.Duration // default 15 min
	Now                 func() time.Time
}

// Issuer signs access tokens.
type Issuer struct {
	o      IssuerOptions
	signer jose.Signer
	key    jose.SigningKey
	jwks   jose.JSONWebKeySet
}

// NewIssuer validates the options and loads the keys.
func NewIssuer(o IssuerOptions) (*Issuer, error) {
	if o.ClientID == "" {
		o.ClientID = "tars"
	}
	if o.AccessTokenLifetime == 0 {
		o.AccessTokenLifetime = 15 * time.Minute
	}
	if o.AccessTokenLifetime < 0 || o.Issuer == "" || len(o.Audience) == 0 {
		return nil, errors.New("identity: Issuer and Audience are required, and the lifetime must be positive")
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	i := &Issuer{o: o, jwks: jose.JSONWebKeySet{Keys: []jose.JSONWebKey{}}}
	if o.Secret != "" {
		if len(o.Secret) < 32 {
			return nil, errors.New("identity: the HS256 secret must be at least 32 bytes")
		}
		i.key = jose.SigningKey{Algorithm: jose.HS256, Key: []byte(o.Secret)}
		s, err := jose.NewSigner(i.key, (&jose.SignerOptions{}).WithType("at+jwt"))
		i.signer = s
		return i, err
	}
	seen := map[string]bool{}
	for _, k := range o.Keys {
		if k.KID == "" || seen[k.KID] {
			return nil, fmt.Errorf("identity: every key needs a unique kid (%q)", k.KID)
		}
		seen[k.KID] = true
		pemText := k.PrivateKeyPEM
		if pemText == "" {
			pemText = k.PublicKeyPEM
		}
		b, _ := pem.Decode([]byte(pemText))
		if b == nil {
			return nil, fmt.Errorf("identity: key %q needs a PEM private or public key", k.KID)
		}
		var pub *ecdsa.PublicKey
		if k.PrivateKeyPEM != "" {
			priv, err := parseECPrivate(b.Bytes)
			if err != nil || priv.Curve != elliptic.P256() {
				return nil, fmt.Errorf("identity: key %q is not a P-256 private key; ES256 needs P-256", k.KID)
			}
			if i.signer != nil {
				return nil, errors.New("identity: only one key may have a private key: the key that signs")
			}
			i.key = jose.SigningKey{Algorithm: jose.ES256, Key: jose.JSONWebKey{Key: priv, KeyID: k.KID}}
			s, err := jose.NewSigner(i.key, (&jose.SignerOptions{}).WithType("at+jwt"))
			if err != nil {
				return nil, err
			}
			i.signer, pub = s, &priv.PublicKey
		} else {
			key, err := x509.ParsePKIXPublicKey(b.Bytes)
			ec, ok := key.(*ecdsa.PublicKey)
			if err != nil || !ok || ec.Curve != elliptic.P256() {
				return nil, fmt.Errorf("identity: key %q is not a P-256 public key", k.KID)
			}
			pub = ec
		}
		i.jwks.Keys = append(i.jwks.Keys, jose.JSONWebKey{Key: pub, KeyID: k.KID, Use: "sig", Algorithm: "ES256"})
	}
	if i.signer == nil {
		return nil, errors.New("identity: one key needs a private key (openssl ecparam -name prime256v1 -genkey -noout), or set an HS256 Secret")
	}
	return i, nil
}

func parseECPrivate(der []byte) (*ecdsa.PrivateKey, error) {
	if k, err := x509.ParseECPrivateKey(der); err == nil {
		return k, nil
	}
	k, err := x509.ParsePKCS8PrivateKey(der)
	if ec, ok := k.(*ecdsa.PrivateKey); ok {
		return ec, nil
	}
	if err == nil {
		err = errors.New("not an EC key")
	}
	return nil, err
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// Issue signs an access token for r.
func (i *Issuer) Issue(r AuthenticationResult) (IssuedToken, error) {
	now := i.o.Now().Unix()
	jti := randomHex(16)
	claims := map[string]any{}
	maps.Copy(claims, r.Claims)
	claims["sub"], claims["client_id"], claims["jti"] = r.Subject, i.o.ClientID, jti
	claims["iss"], claims["iat"], claims["nbf"], claims["exp"] = i.o.Issuer, now, now, now+int64(i.o.AccessTokenLifetime/time.Second)
	if len(i.o.Audience) == 1 {
		claims["aud"] = i.o.Audience[0]
	} else {
		claims["aud"] = i.o.Audience
	}
	if r.SessionVersion != nil {
		claims["sv"] = *r.SessionVersion
	}
	token, err := jwt.Signed(i.signer).Claims(claims).Serialize()
	return IssuedToken{token, jti, claims["exp"].(int64)}, err
}

// Sign signs claims as they are, with the signing key and the given typ (at+jwt, JWT): for an issuer that builds its
// own claims, such as the identity provider.
func (i *Issuer) Sign(claims map[string]any, typ string) (string, error) {
	signer, err := jose.NewSigner(i.key, (&jose.SignerOptions{}).WithType(jose.ContentType(typ)))
	if err != nil {
		return "", err
	}
	return jwt.Signed(signer).Claims(claims).Serialize()
}

// Options are the options the issuer was built with, defaults applied.
func (i *Issuer) Options() IssuerOptions { return i.o }

// JWKS is the published key set (ES256 only).
func (i *Issuer) JWKS() jose.JSONWebKeySet { return i.jwks }

// Discovery is the OpenID Connect discovery document; HS256 has none, since a verifier could also issue.
func (i *Issuer) Discovery() (map[string]string, error) {
	if i.o.Secret != "" {
		return nil, errors.New("identity: discovery needs ES256: whoever can verify an HS256 token could also issue one")
	}
	return map[string]string{"issuer": i.o.Issuer, "jwks_uri": strings.TrimSuffix(i.o.Issuer, "/") + JWKSPath}, nil
}

// Opaque tokens are base64url random bytes; stores keep only the uppercase hex SHA-256, as .NET does.
func opaque(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// HashSecret is how an opaque token is stored.
func HashSecret(secret string) string {
	h := sha256.Sum256([]byte(secret))
	return strings.ToUpper(hex.EncodeToString(h[:]))
}

// RefreshPayload is what a refresh token stands for.
type RefreshPayload struct {
	Subject  string
	Claims   map[string]any
	Metadata map[string]any
}

// RefreshStore keeps refresh tokens by id and secret hash. Take must be atomic: it is what makes a token single-use.
type RefreshStore interface {
	Store(ctx context.Context, id, hash string, p RefreshPayload, expiresAt time.Time) error
	Take(ctx context.Context, id, hash string) (*RefreshPayload, error)
	Get(ctx context.Context, id, hash string) (*RefreshPayload, error)
	Revoke(ctx context.Context, id string) error
	RevokeAll(ctx context.Context, subject string) error
	// SubjectOfUsed is the subject of a token already taken, for reuse detection; empty when unknown.
	SubjectOfUsed(ctx context.Context, id string) (string, error)
}

// RefreshTokens issues and consumes `{id}:{secret}` refresh tokens.
type RefreshTokens struct {
	Store         RefreshStore
	Lifetime      time.Duration // default 7 days
	NoRotation    bool          // keep the token across refreshes
	NoReuseDetect bool          // don't revoke a subject's tokens when a used one comes back
	Now           func() time.Time
}

// Issue returns a new refresh token.
func (t *RefreshTokens) Issue(ctx context.Context, subject string, claims, metadata map[string]any) (string, time.Time, error) {
	life, now := t.Lifetime, time.Now
	if life == 0 {
		life = 7 * 24 * time.Hour
	}
	if t.Now != nil {
		now = t.Now
	}
	id, secret := opaque(16), opaque(32)
	exp := now().Add(life)
	if claims == nil {
		claims = map[string]any{}
	}
	return id + ":" + secret, exp, t.Store.Store(ctx, id, HashSecret(secret), RefreshPayload{subject, claims, metadata}, exp)
}

// Consume returns the payload of a valid token (nil otherwise) and whether a new one should replace it.
func (t *RefreshTokens) Consume(ctx context.Context, token string) (*RefreshPayload, bool, error) {
	id, secret, ok := strings.Cut(token, ":")
	if !ok || id == "" || secret == "" {
		return nil, false, nil
	}
	if t.NoRotation {
		p, err := t.Store.Get(ctx, id, HashSecret(secret))
		return p, false, err
	}
	p, err := t.Store.Take(ctx, id, HashSecret(secret))
	if err != nil || p != nil {
		return p, p != nil, err
	}
	if !t.NoReuseDetect {
		owner, err := t.Store.SubjectOfUsed(ctx, id)
		if err != nil {
			return nil, false, err
		}
		if owner != "" {
			return nil, false, t.Store.RevokeAll(ctx, owner)
		}
	}
	return nil, false, nil
}

// Revoke revokes a token.
func (t *RefreshTokens) Revoke(ctx context.Context, token string) error {
	if id, _, ok := strings.Cut(token, ":"); ok && id != "" {
		return t.Store.Revoke(ctx, id)
	}
	return nil
}

// RevocationStore keeps revoked token ids and session versions.
type RevocationStore interface {
	RevokeJTI(ctx context.Context, jti string, expiresAt time.Time) error
	IsJTIRevoked(ctx context.Context, jti string) (bool, error)
	SessionVersion(ctx context.Context, subject string) (int64, error)
	IncrementSessionVersion(ctx context.Context, subject string) (int64, error)
}

// RevocationCheck refuses a token whose jti was revoked or whose sv is older than the subject's session version.
func RevocationCheck(auth usercontext.Authenticator, store RevocationStore) usercontext.Authenticator {
	return func(r *http.Request) (*usercontext.User, error) {
		u, err := auth(r)
		if err != nil || u == nil {
			return u, err
		}
		if jti, ok := u.Claims["jti"].(string); ok {
			revoked, err := store.IsJTIRevoked(r.Context(), jti)
			if err != nil {
				return nil, err
			}
			if revoked {
				return nil, fmt.Errorf("%w: the token was revoked", usercontext.ErrInvalidToken)
			}
		}
		if sv, ok := u.Claims["sv"].(float64); ok {
			current, err := store.SessionVersion(r.Context(), u.ID)
			if err != nil {
				return nil, err
			}
			if int64(sv) < current {
				return nil, fmt.Errorf("%w: the session was ended", usercontext.ErrInvalidToken)
			}
		}
		return u, nil
	}
}

// MagicLinkStore keeps magic links by hash; Take removes what it returns.
type MagicLinkStore interface {
	Store(ctx context.Context, hash string, payload map[string]any, expiresAt time.Time) error
	Take(ctx context.Context, hash string) (map[string]any, error)
}

// MagicLinks issues single-use sign-in tokens.
type MagicLinks struct {
	Store    MagicLinkStore
	Lifetime time.Duration // default 15 min
}

func (m *MagicLinks) Issue(ctx context.Context, payload map[string]any) (string, time.Time, error) {
	life := m.Lifetime
	if life == 0 {
		life = 15 * time.Minute
	}
	token, exp := opaque(32), time.Now().Add(life)
	return token, exp, m.Store.Store(ctx, HashSecret(token), payload, exp)
}

func (m *MagicLinks) Consume(ctx context.Context, token string) (map[string]any, error) {
	return m.Store.Take(ctx, HashSecret(token))
}

// MemoryStore is a RefreshStore and a RevocationStore in process: one instance, tests and development.
// ponytail: expired entries are dropped when read, never swept; use a database store for a long-running service.
type MemoryStore struct {
	mu       sync.Mutex
	refresh  map[string]memoryRefresh
	used     map[string]string
	revoked  map[string]time.Time
	versions map[string]int64
	links    map[string]memoryLink
	Now      func() time.Time
}

type memoryRefresh struct {
	hash    string
	p       RefreshPayload
	expires time.Time
}

type memoryLink struct {
	p       map[string]any
	expires time.Time
}

func (m *MemoryStore) init() {
	if m.refresh == nil {
		m.refresh, m.used, m.revoked, m.versions, m.links = map[string]memoryRefresh{}, map[string]string{}, map[string]time.Time{}, map[string]int64{}, map[string]memoryLink{}
	}
	if m.Now == nil {
		m.Now = time.Now
	}
}

func (m *MemoryStore) find(id, hash string) *memoryRefresh {
	e, ok := m.refresh[id]
	if !ok || e.hash != hash {
		return nil
	}
	if !e.expires.After(m.Now()) {
		delete(m.refresh, id)
		return nil
	}
	return &e
}

func (m *MemoryStore) Store(_ context.Context, id, hash string, p RefreshPayload, expiresAt time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	m.refresh[id] = memoryRefresh{hash, p, expiresAt}
	return nil
}

func (m *MemoryStore) Take(_ context.Context, id, hash string) (*RefreshPayload, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	e := m.find(id, hash)
	if e == nil {
		return nil, nil
	}
	delete(m.refresh, id)
	m.used[id] = e.p.Subject
	return &e.p, nil
}

func (m *MemoryStore) Get(_ context.Context, id, hash string) (*RefreshPayload, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	if e := m.find(id, hash); e != nil {
		return &e.p, nil
	}
	return nil, nil
}

func (m *MemoryStore) Revoke(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	delete(m.refresh, id)
	return nil
}

func (m *MemoryStore) RevokeAll(_ context.Context, subject string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	for id, e := range m.refresh {
		if e.p.Subject == subject {
			delete(m.refresh, id)
		}
	}
	return nil
}

func (m *MemoryStore) SubjectOfUsed(_ context.Context, id string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	return m.used[id], nil
}

func (m *MemoryStore) RevokeJTI(_ context.Context, jti string, expiresAt time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	m.revoked[jti] = expiresAt
	return nil
}

func (m *MemoryStore) IsJTIRevoked(_ context.Context, jti string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	until, ok := m.revoked[jti]
	if ok && !until.After(m.Now()) {
		delete(m.revoked, jti)
		ok = false
	}
	return ok, nil
}

func (m *MemoryStore) SessionVersion(_ context.Context, subject string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	return m.versions[subject], nil
}

func (m *MemoryStore) IncrementSessionVersion(_ context.Context, subject string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	m.versions[subject]++
	return m.versions[subject], nil
}

// MemoryLinks is a MagicLinkStore in process (MemoryStore can't be both: Store and Take have other signatures).
type MemoryLinks struct{ m MemoryStore }

func (l *MemoryLinks) Store(_ context.Context, hash string, p map[string]any, expiresAt time.Time) error {
	l.m.mu.Lock()
	defer l.m.mu.Unlock()
	l.m.init()
	l.m.links[hash] = memoryLink{p, expiresAt}
	return nil
}

func (l *MemoryLinks) Take(_ context.Context, hash string) (map[string]any, error) {
	l.m.mu.Lock()
	defer l.m.mu.Unlock()
	l.m.init()
	e, ok := l.m.links[hash]
	delete(l.m.links, hash)
	if !ok || !e.expires.After(l.m.Now()) {
		return nil, nil
	}
	return e.p, nil
}
