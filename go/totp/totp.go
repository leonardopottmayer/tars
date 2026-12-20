// Package totp is two-factor sign-in with an authenticator app as spec/totp.md says: RFC 6238 (SHA-1, 6 digits, 30 s,
// one step of drift, no step used twice), the otpauth:// enrollment URI, and recovery codes stored as SHA-256 hashes.
package totp

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/dataprotection"
)

// The error codes.
const (
	CodeNotEnabled     = "Tars.Totp.NotEnabled"
	CodeAlreadyEnabled = "Tars.Totp.AlreadyEnabled"
	CodeInvalidCode    = "Tars.Totp.InvalidCode"
)

func errNotEnabled() error {
	return core.NewValidation(nil, CodeNotEnabled, "The user has no authenticator app enrolled.")
}
func errAlreadyEnabled() error {
	return core.NewConflict(CodeAlreadyEnabled, "The user already has an authenticator app enabled; disable it first.")
}
func errInvalidCode() error { return core.NewUnauthorized(CodeInvalidCode, "The code is not valid.") }

const period = 30

const base32Chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

// StepAt is the time step of t.
func StepAt(t time.Time) int64 { return t.Unix() / period }

// Code is the 6-digit code of a Base32 secret at a step (RFC 4226 dynamic truncation over HMAC-SHA1).
func Code(secret string, step int64) (string, error) {
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(strings.TrimRight(secret, "=")))
	if err != nil {
		return "", fmt.Errorf("totp: the secret is not Base32: %w", err)
	}
	m := hmac.New(sha1.New, key)
	_ = binary.Write(m, binary.BigEndian, step)
	h := m.Sum(nil)
	o := h[len(h)-1] & 0x0f
	n := binary.BigEndian.Uint32(h[o:o+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", n%1_000_000), nil
}

// NewSecret is a random 160-bit secret in Base32.
func NewSecret() string {
	b := make([]byte, 20)
	_, _ = rand.Read(b)
	return base32.StdEncoding.EncodeToString(b)
}

// RFC 3986 unreserved characters stay; everything else is percent-encoded.
func escape(s string) string { return strings.ReplaceAll(url.QueryEscape(s), "+", "%20") }

// EnrollmentURI is the otpauth:// URI the authenticator app scans.
func EnrollmentURI(secret, issuer, account string) string {
	return fmt.Sprintf("otpauth://totp/%s:%s?secret=%s&issuer=%s&algorithm=SHA1&digits=6&period=%d", escape(issuer), escape(account), secret, escape(issuer), period)
}

// ProtectionContext is the data-protection context of a user's secret.
func ProtectionContext(userID string) string { return "tars.totp." + userID }

var separators = regexp.MustCompile(`[-\s]`)

// HashRecoveryCode is how a recovery code is stored: SHA-256 hex of the code without separators, upper case.
func HashRecoveryCode(code string) string {
	h := sha256.Sum256([]byte(strings.ToUpper(separators.ReplaceAllString(code, ""))))
	return hex.EncodeToString(h[:])
}

// NewRecoveryCode is XXXXX-XXXXX in Base32 characters.
func NewRecoveryCode() string {
	b := make([]byte, 10)
	for i := range b {
		n, _ := rand.Int(rand.Reader, big.NewInt(32))
		b[i] = base32Chars[n.Int64()]
	}
	return string(b[:5]) + "-" + string(b[5:])
}

// Credential is a user's authenticator: pending until ConfirmedAt is set.
type Credential struct {
	UserID          string
	ProtectedSecret string
	ConfirmedAt     *time.Time
	LastUsedStep    *int64
}

// Store keeps credentials and recovery codes; TryRecordStep and TryConsumeRecoveryCode must be atomic (a conditional
// update), since they are what stops a replay.
type Store interface {
	Find(ctx context.Context, userID string) (*Credential, error)
	Save(ctx context.Context, c Credential) error
	Delete(ctx context.Context, userID string) error
	// TryRecordStep records step when it is after the last used one, and reports whether it did.
	TryRecordStep(ctx context.Context, userID string, step int64) (bool, error)
	ReplaceRecoveryCodes(ctx context.Context, userID string, hashes []string) error
	TryConsumeRecoveryCode(ctx context.Context, userID, hash string, usedAt time.Time) (bool, error)
}

// Service enrolls and verifies.
type Service struct {
	Store             Store
	Protector         *dataprotection.Protector
	Issuer            string
	RecoveryCodeCount int // default 10
	Now               func() time.Time
}

// Enrollment is what the user scans.
type Enrollment struct{ Secret, URI string }

// Method is how a sign-in was verified.
type Method string

const (
	MethodTOTP         Method = "totp"
	MethodRecoveryCode Method = "recovery-code"
)

func (s *Service) now() time.Time {
	if s.Now == nil {
		return time.Now()
	}
	return s.Now()
}

var sixDigits = regexp.MustCompile(`^\d{6}$`)

// accept checks code against the current step and one either way, then records the step atomically.
func (s *Service) accept(ctx context.Context, c *Credential, code string) (bool, error) {
	if !sixDigits.MatchString(code) {
		return false, nil
	}
	secret, err := s.Protector.Unprotect(c.ProtectedSecret, ProtectionContext(c.UserID))
	if err != nil {
		return false, err
	}
	current := StepAt(s.now())
	matched := int64(-1)
	for step := current - 1; step <= current+1; step++ {
		want, err := Code(secret, step)
		if err != nil {
			return false, err
		}
		if subtle.ConstantTimeCompare([]byte(want), []byte(code)) == 1 {
			matched = step
		}
	}
	if matched < 0 || (c.LastUsedStep != nil && matched <= *c.LastUsedStep) {
		return false, nil
	}
	return s.Store.TryRecordStep(ctx, c.UserID, matched)
}

func (s *Service) issueRecoveryCodes(ctx context.Context, userID string) ([]string, error) {
	n := s.RecoveryCodeCount
	if n == 0 {
		n = 10
	}
	codes, hashes := make([]string, n), make([]string, n)
	for i := range codes {
		codes[i] = NewRecoveryCode()
		hashes[i] = HashRecoveryCode(codes[i])
	}
	return codes, s.Store.ReplaceRecoveryCodes(ctx, userID, hashes)
}

// IsEnabled reports whether the user has a confirmed authenticator.
func (s *Service) IsEnabled(ctx context.Context, userID string) (bool, error) {
	c, err := s.Store.Find(ctx, userID)
	return err == nil && c != nil && c.ConfirmedAt != nil, err
}

// BeginEnrollment stores a new pending secret and returns it with its URI.
func (s *Service) BeginEnrollment(ctx context.Context, userID, account string) (Enrollment, error) {
	if s.Issuer == "" {
		return Enrollment{}, errors.New("totp: Issuer is required")
	}
	if on, err := s.IsEnabled(ctx, userID); err != nil || on {
		if err == nil {
			err = errAlreadyEnabled()
		}
		return Enrollment{}, err
	}
	secret := NewSecret()
	if err := s.Store.Save(ctx, Credential{UserID: userID, ProtectedSecret: s.Protector.Protect(secret, ProtectionContext(userID))}); err != nil {
		return Enrollment{}, err
	}
	return Enrollment{secret, EnrollmentURI(secret, s.Issuer, account)}, nil
}

// ConfirmEnrollment enables the pending secret with its first code and returns the recovery codes.
func (s *Service) ConfirmEnrollment(ctx context.Context, userID, code string) ([]string, error) {
	c, err := s.Store.Find(ctx, userID)
	if err != nil {
		return nil, err
	}
	if c == nil || c.ConfirmedAt != nil {
		return nil, errNotEnabled()
	}
	ok, err := s.accept(ctx, c, strings.Join(strings.Fields(code), ""))
	if err != nil || !ok {
		if err == nil {
			err = errInvalidCode()
		}
		return nil, err
	}
	if recorded, err := s.Store.Find(ctx, userID); err != nil {
		return nil, err
	} else if recorded != nil {
		c = recorded
	}
	at := s.now()
	c.ConfirmedAt = &at
	if err := s.Store.Save(ctx, *c); err != nil {
		return nil, err
	}
	return s.issueRecoveryCodes(ctx, userID)
}

// Verify checks a 6-digit code or a recovery code (used once).
func (s *Service) Verify(ctx context.Context, userID, code string) (Method, error) {
	c, err := s.Store.Find(ctx, userID)
	if err != nil {
		return "", err
	}
	if c == nil || c.ConfirmedAt == nil {
		return "", errNotEnabled()
	}
	normalized := strings.Join(strings.Fields(code), "")
	if sixDigits.MatchString(normalized) {
		ok, err := s.accept(ctx, c, normalized)
		if err != nil {
			return "", err
		}
		if ok {
			return MethodTOTP, nil
		}
		return "", errInvalidCode()
	}
	if normalized != "" {
		ok, err := s.Store.TryConsumeRecoveryCode(ctx, userID, HashRecoveryCode(normalized), s.now())
		if err != nil {
			return "", err
		}
		if ok {
			return MethodRecoveryCode, nil
		}
	}
	return "", errInvalidCode()
}

// RegenerateRecoveryCodes replaces the recovery codes.
func (s *Service) RegenerateRecoveryCodes(ctx context.Context, userID string) ([]string, error) {
	if on, err := s.IsEnabled(ctx, userID); err != nil || !on {
		if err == nil {
			err = errNotEnabled()
		}
		return nil, err
	}
	return s.issueRecoveryCodes(ctx, userID)
}

// Disable removes the authenticator and its recovery codes.
func (s *Service) Disable(ctx context.Context, userID string) error {
	return s.Store.Delete(ctx, userID)
}
