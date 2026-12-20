// Package passkeys registers passkeys and signs in with them (WebAuthn) as spec/passkeys.md says: discoverable
// credentials, user verification required, no attestation, ceremonies used once, counters that only move on. The
// WebAuthn checks are go-webauthn's protocol layer.
package passkeys

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/core"
)

// The error codes.
const (
	CodeCeremonyNotFound   = "Tars.Passkey.CeremonyNotFound"
	CodeVerificationFailed = "Tars.Passkey.VerificationFailed"
	CodeUnknownCredential  = "Tars.Passkey.UnknownCredential"
	CodeCredentialExists   = "Tars.Passkey.CredentialExists"
)

func errCeremonyNotFound() error {
	return core.NewValidation(nil, CodeCeremonyNotFound, "The passkey ceremony is unknown, already used or expired.")
}

func errVerificationFailed(cause error) error {
	e := core.NewUnauthorized(CodeVerificationFailed, "The passkey response could not be verified.")
	e.Cause = cause
	return e
}

// Options are the relying party's.
type Options struct {
	RPID, RPName     string
	Origins          []string
	CeremonyLifetime time.Duration // default 5 min
	Timeout          time.Duration // the browser's, default 60 s
}

// Validate fails fast on a missing or malformed option.
func (o Options) Validate() error {
	if o.RPID == "" || o.RPName == "" || len(o.Origins) == 0 {
		return errors.New("passkeys: RPID, RPName and at least one origin are required")
	}
	for _, origin := range o.Origins {
		if u, err := url.Parse(origin); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return errors.New("passkeys: the origin " + origin + " is not an absolute http(s) URL")
		}
	}
	if o.CeremonyLifetime < 0 || o.Timeout < 0 {
		return errors.New("passkeys: the ceremony lifetime and timeout must be positive")
	}
	return nil
}

// User is who registers a passkey; Handle is the opaque WebAuthn user handle (not an email).
type User struct {
	Handle            []byte
	Name, DisplayName string
}

// Registration is what a verified registration yields.
type Registration struct {
	CredentialID, PublicKey []byte // PublicKey is the COSE key
	SignCount               uint32
	Transports              []string
	AAGUID                  string
	BackupEligible          bool
	BackedUp                bool
}

// Passkey is a stored passkey.
type Passkey struct {
	Registration
	UserHandle []byte
	Name       string
	CreatedAt  time.Time
	LastUsedAt *time.Time
}

// Assertion is what a verified sign-in yields.
type Assertion struct {
	CredentialID, UserHandle []byte
	SignCount                uint32
	BackedUp                 bool
}

// CredentialStore keeps the passkeys.
type CredentialStore interface {
	Find(ctx context.Context, credentialID []byte) (*Passkey, error)
	List(ctx context.Context, userHandle []byte) ([]Passkey, error)
	Add(ctx context.Context, p Passkey) error
	RecordUse(ctx context.Context, credentialID []byte, signCount uint32, backedUp bool, usedAt time.Time) error
}

// Challenge is an open ceremony: the options sent to the browser.
type Challenge struct {
	Kind        string // registration | sign-in
	OptionsJSON string
	UserHandle  []byte
}

// CeremonyStore keeps open ceremonies; Take removes what it returns (a ceremony is used once).
type CeremonyStore interface {
	Store(ctx context.Context, id string, c Challenge, expiresAt time.Time) error
	Take(ctx context.Context, id string) (*Challenge, error)
}

// Ceremony is what Begin* returns: the id to finish with and the options for navigator.credentials.
type Ceremony struct {
	ID          string
	OptionsJSON string
}

// Service runs the ceremonies.
type Service struct {
	Options     Options
	Credentials CredentialStore
	Ceremonies  CeremonyStore
	Now         func() time.Time
}

func (s *Service) now() time.Time {
	if s.Now == nil {
		return time.Now()
	}
	return s.Now()
}

var b64 = base64.RawURLEncoding

func randomB64(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return b64.EncodeToString(b)
}

func (s *Service) open(ctx context.Context, c Challenge) (Ceremony, error) {
	id, life := randomB64(32), s.Options.CeremonyLifetime
	if life == 0 {
		life = 5 * time.Minute
	}
	return Ceremony{id, c.OptionsJSON}, s.Ceremonies.Store(ctx, id, c, s.now().Add(life))
}

func (s *Service) timeout() int64 {
	if s.Options.Timeout == 0 {
		return 60000
	}
	return s.Options.Timeout.Milliseconds()
}

type credentialDescriptor struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// BeginRegistration opens a registration for user, excluding the passkeys they have.
func (s *Service) BeginRegistration(ctx context.Context, u User) (Ceremony, error) {
	existing, err := s.Credentials.List(ctx, u.Handle)
	if err != nil {
		return Ceremony{}, err
	}
	exclude := []credentialDescriptor{}
	for _, p := range existing {
		exclude = append(exclude, credentialDescriptor{"public-key", b64.EncodeToString(p.CredentialID)})
	}
	opts, _ := json.Marshal(map[string]any{
		"rp":                     map[string]string{"id": s.Options.RPID, "name": s.Options.RPName},
		"user":                   map[string]string{"id": b64.EncodeToString(u.Handle), "name": u.Name, "displayName": u.DisplayName},
		"challenge":              randomB64(32),
		"pubKeyCredParams":       []map[string]any{{"type": "public-key", "alg": -7}, {"type": "public-key", "alg": -257}},
		"timeout":                s.timeout(),
		"excludeCredentials":     exclude,
		"authenticatorSelection": map[string]any{"residentKey": "required", "requireResidentKey": true, "userVerification": "required"},
		"attestation":            "none",
	})
	return s.open(ctx, Challenge{Kind: "registration", OptionsJSON: string(opts), UserHandle: u.Handle})
}

// BeginSignIn opens a sign-in with any discoverable passkey.
func (s *Service) BeginSignIn(ctx context.Context) (Ceremony, error) {
	opts, _ := json.Marshal(map[string]any{
		"challenge": randomB64(32), "timeout": s.timeout(), "rpId": s.Options.RPID,
		"allowCredentials": []credentialDescriptor{}, "userVerification": "required",
	})
	return s.open(ctx, Challenge{Kind: "sign-in", OptionsJSON: string(opts)})
}

type storedOptions struct {
	Challenge        string                         `json:"challenge"`
	PubKeyCredParams []protocol.CredentialParameter `json:"pubKeyCredParams"`
}

// VerifyRegistration checks a registration response against the options its ceremony sent.
func (o Options) VerifyRegistration(optionsJSON, responseJSON string) (Registration, error) {
	var opts storedOptions
	if err := json.Unmarshal([]byte(optionsJSON), &opts); err != nil {
		return Registration{}, err
	}
	p, err := protocol.ParseCredentialCreationResponseBytes([]byte(responseJSON))
	if err != nil {
		return Registration{}, errVerificationFailed(err)
	}
	if _, err := p.Verify(opts.Challenge, o.RPID, o.Origins, nil, nil, protocol.TopOriginExplicitVerificationMode, false, true, true, nil,
		opts.PubKeyCredParams, protocol.AttestationPolicy{}, protocol.SignaturePolicy{}); err != nil {
		return Registration{}, errVerificationFailed(err)
	}
	ad := p.Response.AttestationObject.AuthData
	r := Registration{
		CredentialID: ad.AttData.CredentialID, PublicKey: ad.AttData.CredentialPublicKey, SignCount: ad.Counter,
		BackupEligible: ad.Flags.HasBackupEligible(), BackedUp: ad.Flags.HasBackupState(), Transports: []string{},
	}
	if g, err := uuid.FromBytes(ad.AttData.AAGUID); err == nil && g != uuid.Nil {
		r.AAGUID = g.String()
	}
	for _, t := range p.Response.Transports {
		r.Transports = append(r.Transports, string(t))
	}
	return r, nil
}

// VerifySignIn checks a sign-in response against the options its ceremony sent and the stored passkey: the signature,
// the owner and the counter.
func (o Options) VerifySignIn(optionsJSON, responseJSON string, stored Passkey) (Assertion, error) {
	var opts storedOptions
	if err := json.Unmarshal([]byte(optionsJSON), &opts); err != nil {
		return Assertion{}, err
	}
	p, err := protocol.ParseCredentialRequestResponseBytes([]byte(responseJSON))
	if err != nil {
		return Assertion{}, errVerificationFailed(err)
	}
	if err := p.Verify(opts.Challenge, o.RPID, "", o.Origins, nil, nil, protocol.TopOriginExplicitVerificationMode, false, true, true,
		stored.PublicKey, protocol.SignaturePolicy{}); err != nil {
		return Assertion{}, errVerificationFailed(err)
	}
	ad := p.Response.AuthenticatorData
	if !bytes.Equal(p.Response.UserHandle, stored.UserHandle) {
		return Assertion{}, errVerificationFailed(errors.New("the user handle does not own the credential"))
	}
	if !CounterMovedOn(stored.SignCount, ad.Counter) {
		return Assertion{}, errVerificationFailed(errors.New("the counter did not move on: a cloned authenticator"))
	}
	return Assertion{CredentialID: p.RawID, UserHandle: p.Response.UserHandle, SignCount: ad.Counter, BackedUp: ad.Flags.HasBackupState()}, nil
}

// CounterMovedOn: both zero (synced passkeys keep it at zero), or the received counter is higher.
func CounterMovedOn(stored, received uint32) bool {
	return (stored == 0 && received == 0) || received > stored
}

// FinishRegistration verifies the response and stores the passkey under name.
func (s *Service) FinishRegistration(ctx context.Context, ceremonyID, responseJSON, name string) (*Passkey, error) {
	c, err := s.Ceremonies.Take(ctx, ceremonyID)
	if err != nil {
		return nil, err
	}
	if c == nil || c.Kind != "registration" || c.UserHandle == nil {
		return nil, errCeremonyNotFound()
	}
	r, err := s.Options.VerifyRegistration(c.OptionsJSON, responseJSON)
	if err != nil {
		return nil, err
	}
	if found, err := s.Credentials.Find(ctx, r.CredentialID); err != nil {
		return nil, err
	} else if found != nil {
		return nil, core.NewConflict(CodeCredentialExists, "The passkey is already registered.")
	}
	p := Passkey{Registration: r, UserHandle: c.UserHandle, Name: name, CreatedAt: s.now()}
	return &p, s.Credentials.Add(ctx, p)
}

// FinishSignIn verifies the response and returns whose passkey signed.
func (s *Service) FinishSignIn(ctx context.Context, ceremonyID, responseJSON string) (Assertion, error) {
	c, err := s.Ceremonies.Take(ctx, ceremonyID)
	if err != nil {
		return Assertion{}, err
	}
	if c == nil || c.Kind != "sign-in" {
		return Assertion{}, errCeremonyNotFound()
	}
	var raw struct{ RawID string }
	if json.Unmarshal([]byte(responseJSON), &raw) != nil || raw.RawID == "" {
		return Assertion{}, errVerificationFailed(nil)
	}
	id, err := b64.DecodeString(raw.RawID)
	if err != nil {
		return Assertion{}, errVerificationFailed(err)
	}
	stored, err := s.Credentials.Find(ctx, id)
	if err != nil {
		return Assertion{}, err
	}
	if stored == nil {
		return Assertion{}, core.NewUnauthorized(CodeUnknownCredential, "The passkey is not registered.")
	}
	a, err := s.Options.VerifySignIn(c.OptionsJSON, responseJSON, *stored)
	if err != nil {
		return Assertion{}, err
	}
	return a, s.Credentials.RecordUse(ctx, stored.CredentialID, a.SignCount, a.BackedUp, s.now())
}

// MemoryCeremonies keeps ceremonies in memory: one instance only.
type MemoryCeremonies struct {
	mu   sync.Mutex
	open map[string]memoryCeremony
	Now  func() time.Time
}

type memoryCeremony struct {
	c       Challenge
	expires time.Time
}

func (m *MemoryCeremonies) now() time.Time {
	if m.Now == nil {
		return time.Now()
	}
	return m.Now()
}

func (m *MemoryCeremonies) Store(_ context.Context, id string, c Challenge, expiresAt time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.open == nil {
		m.open = map[string]memoryCeremony{}
	}
	for k, v := range m.open {
		if !v.expires.After(m.now()) {
			delete(m.open, k)
		}
	}
	m.open[id] = memoryCeremony{c, expiresAt}
	return nil
}

func (m *MemoryCeremonies) Take(_ context.Context, id string) (*Challenge, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.open[id]
	delete(m.open, id)
	if !ok || !v.expires.After(m.now()) {
		return nil, nil
	}
	return &v.c, nil
}
