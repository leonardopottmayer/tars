package passkeys_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/passkeys"
)

var b64 = base64.RawURLEncoding

type vectors struct {
	RPID         string `json:"rpId"`
	Origins      []string
	Registration []struct {
		Name     string
		Options  json.RawMessage
		Response json.RawMessage
		Expected *struct {
			CredentialID, UserHandle, PublicKey, AAGUID string
			SignCount                                   uint32
			BackupEligible, BackedUp                    bool
			Transports                                  []string
		}
		Error string
	}
	SignIn []struct {
		Name       string
		Options    json.RawMessage
		Response   json.RawMessage
		Credential *struct {
			ID, UserHandle, PublicKey string
			SignCount                 uint32
		}
		Expected *struct {
			UserHandle, CredentialID string
			SignCount                uint32
		}
		Error string
	}
}

type memCredentials struct{ list []passkeys.Passkey }

func (m *memCredentials) Find(_ context.Context, id []byte) (*passkeys.Passkey, error) {
	for _, p := range m.list {
		if bytes.Equal(p.CredentialID, id) {
			return &p, nil
		}
	}
	return nil, nil
}
func (m *memCredentials) List(_ context.Context, h []byte) ([]passkeys.Passkey, error) {
	var out []passkeys.Passkey
	for _, p := range m.list {
		if bytes.Equal(p.UserHandle, h) {
			out = append(out, p)
		}
	}
	return out, nil
}
func (m *memCredentials) Add(_ context.Context, p passkeys.Passkey) error {
	m.list = append(m.list, p)
	return nil
}
func (m *memCredentials) RecordUse(_ context.Context, id []byte, n uint32, backedUp bool, at time.Time) error {
	for i := range m.list {
		if bytes.Equal(m.list[i].CredentialID, id) {
			m.list[i].SignCount, m.list[i].BackedUp, m.list[i].LastUsedAt = n, backedUp, &at
		}
	}
	return nil
}

func codeOf(err error) string {
	if e, ok := core.AsError(err); ok {
		return e.Code
	}
	if err != nil {
		return err.Error()
	}
	return ""
}

func dec(s string) []byte { b, _ := b64.DecodeString(s); return b }

func TestConformance(t *testing.T) {
	var v vectors
	conformance.Load(t, "passkeys", &v)
	ctx := context.Background()
	newService := func(creds *memCredentials) *passkeys.Service {
		return &passkeys.Service{Options: passkeys.Options{RPID: v.RPID, RPName: "Example", Origins: v.Origins}, Credentials: creds, Ceremonies: &passkeys.MemoryCeremonies{}}
	}

	for _, c := range v.Registration {
		var opts struct{ User struct{ ID string } }
		_ = json.Unmarshal(c.Options, &opts)
		s := newService(&memCredentials{})
		_ = s.Ceremonies.Store(ctx, "c", passkeys.Challenge{Kind: "registration", OptionsJSON: string(c.Options), UserHandle: dec(opts.User.ID)}, time.Now().Add(time.Minute))
		p, err := s.FinishRegistration(ctx, "c", string(c.Response), "laptop")
		if c.Error != "" {
			if codeOf(err) != c.Error {
				t.Errorf("%s: got %v", c.Name, err)
			}
			continue
		}
		e := c.Expected
		if err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		if b64.EncodeToString(p.CredentialID) != e.CredentialID || b64.EncodeToString(p.UserHandle) != e.UserHandle || b64.EncodeToString(p.PublicKey) != e.PublicKey ||
			p.SignCount != e.SignCount || p.AAGUID != e.AAGUID || p.BackupEligible != e.BackupEligible || p.BackedUp != e.BackedUp || !slices.Equal(p.Transports, e.Transports) {
			t.Errorf("%s: %+v", c.Name, p)
		}
	}

	for _, c := range v.SignIn {
		creds := &memCredentials{}
		if k := c.Credential; k != nil {
			creds.list = append(creds.list, passkeys.Passkey{Registration: passkeys.Registration{CredentialID: dec(k.ID), PublicKey: dec(k.PublicKey), SignCount: k.SignCount}, UserHandle: dec(k.UserHandle)})
		}
		s := newService(creds)
		_ = s.Ceremonies.Store(ctx, "c", passkeys.Challenge{Kind: "sign-in", OptionsJSON: string(c.Options)}, time.Now().Add(time.Minute))
		a, err := s.FinishSignIn(ctx, "c", string(c.Response))
		if c.Error != "" {
			if codeOf(err) != c.Error {
				t.Errorf("%s: got %v", c.Name, err)
			}
			continue
		}
		e := c.Expected
		if err != nil || b64.EncodeToString(a.UserHandle) != e.UserHandle || b64.EncodeToString(a.CredentialID) != e.CredentialID || a.SignCount != e.SignCount || creds.list[0].SignCount != e.SignCount {
			t.Errorf("%s: %+v %v", c.Name, a, err)
		}
	}
}

func TestCeremonies(t *testing.T) {
	ctx := context.Background()
	s := &passkeys.Service{Options: passkeys.Options{RPID: "example.com", RPName: "Example", Origins: []string{"https://example.com"}}, Credentials: &memCredentials{}, Ceremonies: &passkeys.MemoryCeremonies{}}
	if err := s.Options.Validate(); err != nil {
		t.Fatal(err)
	}
	c, err := s.BeginRegistration(ctx, passkeys.User{Handle: []byte{1, 2}, Name: "ana", DisplayName: "Ana"})
	if err != nil {
		t.Fatal(err)
	}
	var opts struct {
		User                   struct{ ID string }
		AuthenticatorSelection struct{ UserVerification string }
	}
	_ = json.Unmarshal([]byte(c.OptionsJSON), &opts)
	if opts.User.ID != "AQI" || opts.AuthenticatorSelection.UserVerification != "required" {
		t.Fatal(c.OptionsJSON)
	}
	if _, err := s.FinishRegistration(ctx, c.ID, "{}", "x"); codeOf(err) != passkeys.CodeVerificationFailed {
		t.Fatal(err)
	}
	if _, err := s.FinishRegistration(ctx, c.ID, "{}", "x"); codeOf(err) != passkeys.CodeCeremonyNotFound {
		t.Fatal("a ceremony was used twice:", err)
	}
	signIn, _ := s.BeginSignIn(ctx)
	if _, err := s.FinishRegistration(ctx, signIn.ID, "{}", "x"); codeOf(err) != passkeys.CodeCeremonyNotFound {
		t.Fatal("a sign-in ceremony finished a registration:", err)
	}
}
