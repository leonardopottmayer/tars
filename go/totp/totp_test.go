package totp_test

import (
	"context"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/dataprotection"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/totp"
)

type vectors struct {
	Secret string
	Codes  []struct {
		Unix, Step int64
		Code       string
	}
	URIs   []struct{ Issuer, Account, URI string } `json:"uris"`
	Now    int64
	Verify []struct {
		Reason, Code string
		LastUsedStep *int64
		Step         int64
		Fails        bool
	}
	RecoveryCodes []struct{ Input, Normalized, Hash string }
}

type memStore struct {
	mu    sync.Mutex
	creds map[string]totp.Credential
	codes map[string][]string
}

func newStore() *memStore {
	return &memStore{creds: map[string]totp.Credential{}, codes: map[string][]string{}}
}

func (m *memStore) Find(_ context.Context, id string) (*totp.Credential, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.creds[id]
	if !ok {
		return nil, nil
	}
	return &c, nil
}
func (m *memStore) Save(_ context.Context, c totp.Credential) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.creds[c.UserID] = c
	return nil
}
func (m *memStore) Delete(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.creds, id)
	delete(m.codes, id)
	return nil
}
func (m *memStore) TryRecordStep(_ context.Context, id string, step int64) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c := m.creds[id]
	if c.LastUsedStep != nil && step <= *c.LastUsedStep {
		return false, nil
	}
	c.LastUsedStep = &step
	m.creds[id] = c
	return true, nil
}
func (m *memStore) ReplaceRecoveryCodes(_ context.Context, id string, hashes []string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.codes[id] = hashes
	return nil
}
func (m *memStore) TryConsumeRecoveryCode(_ context.Context, id, hash string, _ time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := slices.Index(m.codes[id], hash)
	if i < 0 {
		return false, nil
	}
	m.codes[id] = slices.Delete(m.codes[id], i, i+1)
	return true, nil
}

func codeOf(err error) string {
	if e, ok := core.AsError(err); ok {
		return e.Code
	}
	return ""
}

func TestConformance(t *testing.T) {
	var v vectors
	conformance.Load(t, "totp", &v)
	for _, c := range v.Codes {
		if got, err := totp.Code(v.Secret, totp.StepAt(time.Unix(c.Unix, 0))); err != nil || got != c.Code || totp.StepAt(time.Unix(c.Unix, 0)) != c.Step {
			t.Errorf("%d: %s (%v), want %s", c.Unix, got, err, c.Code)
		}
	}
	for _, c := range v.URIs {
		if got := totp.EnrollmentURI(v.Secret, c.Issuer, c.Account); got != c.URI {
			t.Errorf("uri %s", got)
		}
	}
	for _, c := range v.RecoveryCodes {
		if got := totp.HashRecoveryCode(c.Input); got != c.Hash {
			t.Errorf("%q: %s", c.Input, got)
		}
	}

	// verify: the vector's secret enrolled and confirmed, with its last used step.
	p, _ := dataprotection.New(map[string]string{"v1": "ZXhhbXBsZS1vbmx5LWtleS1kby1ub3QtdXNlLWl0ISE="}, "v1")
	ctx := context.Background()
	for _, c := range v.Verify {
		store := newStore()
		confirmed := time.Unix(0, 0)
		_ = store.Save(ctx, totp.Credential{UserID: "u", ProtectedSecret: p.Protect(v.Secret, totp.ProtectionContext("u")), ConfirmedAt: &confirmed, LastUsedStep: c.LastUsedStep})
		s := totp.Service{Store: store, Protector: p, Issuer: "Tars", Now: func() time.Time { return time.Unix(v.Now, 0) }}
		m, err := s.Verify(ctx, "u", c.Code)
		if c.Fails {
			if codeOf(err) != totp.CodeInvalidCode {
				t.Errorf("%s: got %v %v", c.Reason, m, err)
			}
			continue
		}
		if err != nil || m != totp.MethodTOTP || *store.creds["u"].LastUsedStep != c.Step {
			t.Errorf("%s: %v %v", c.Reason, m, err)
		}
	}
}

func TestService(t *testing.T) {
	ctx := context.Background()
	p, _ := dataprotection.New(map[string]string{"v1": "ZXhhbXBsZS1vbmx5LWtleS1kby1ub3QtdXNlLWl0ISE="}, "v1")
	now := time.Unix(1_800_000_000, 0)
	s := totp.Service{Store: newStore(), Protector: p, Issuer: "Tars", RecoveryCodeCount: 3, Now: func() time.Time { return now }}

	if _, err := s.Verify(ctx, "u", "123456"); codeOf(err) != totp.CodeNotEnabled {
		t.Fatal(err)
	}
	e, err := s.BeginEnrollment(ctx, "u", "ana@example.com")
	if err != nil || !strings.HasPrefix(e.URI, "otpauth://totp/Tars:ana%40example.com?secret="+e.Secret) {
		t.Fatal(e, err)
	}
	code, _ := totp.Code(e.Secret, totp.StepAt(now))
	if _, err := s.ConfirmEnrollment(ctx, "u", "000000"); codeOf(err) != totp.CodeInvalidCode {
		t.Fatal(err)
	}
	recovery, err := s.ConfirmEnrollment(ctx, "u", code)
	if err != nil || len(recovery) != 3 {
		t.Fatal(recovery, err)
	}
	if _, err := s.BeginEnrollment(ctx, "u", "x"); codeOf(err) != totp.CodeAlreadyEnabled {
		t.Fatal(err)
	}
	if _, err := s.Verify(ctx, "u", code); codeOf(err) != totp.CodeInvalidCode {
		t.Fatal("the confirming code was replayed:", err)
	}
	now = now.Add(30 * time.Second)
	next, _ := totp.Code(e.Secret, totp.StepAt(now))
	if m, err := s.Verify(ctx, "u", next); err != nil || m != totp.MethodTOTP {
		t.Fatal(m, err)
	}
	if m, err := s.Verify(ctx, "u", strings.ToLower(recovery[0])); err != nil || m != totp.MethodRecoveryCode {
		t.Fatal(m, err)
	}
	if _, err := s.Verify(ctx, "u", recovery[0]); codeOf(err) != totp.CodeInvalidCode {
		t.Fatal("a recovery code was used twice")
	}
	if _, err := s.RegenerateRecoveryCodes(ctx, "u"); err != nil {
		t.Fatal(err)
	}
	_ = s.Disable(ctx, "u")
	if on, _ := s.IsEnabled(ctx, "u"); on {
		t.Fatal("still enabled")
	}
}
