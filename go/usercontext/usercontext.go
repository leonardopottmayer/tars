// Package usercontext finds the user of a request from its access token, verified as spec/tokens.md says (RFC 9068
// profile, keys from OpenID Connect Discovery and the JWKS), and carries it on the context.Context.
package usercontext

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/leonardopottmayer/tars/go/core"
)

// User is the user a request acts for, from the access token's claims.
type User struct {
	ID        string         // sub: the key for permissions
	ClientID  string         // client_id
	TenantKey string         // tenant_key, in multitenant applications
	Scopes    []string       // scope, split
	Claims    map[string]any // every claim, the application's own included
}

// FromClaims builds the user from claims already verified.
func FromClaims(claims map[string]any) *User {
	u := &User{Claims: claims}
	u.ID, _ = claims["sub"].(string)
	u.ClientID, _ = claims["client_id"].(string)
	u.TenantKey, _ = claims["tenant_key"].(string)
	if s, ok := claims["scope"].(string); ok {
		u.Scopes = strings.Fields(s)
	}
	return u
}

type key struct{}

// With returns ctx carrying u.
func With(ctx context.Context, u *User) context.Context { return context.WithValue(ctx, key{}, u) }

// From is the user of the running request, or nil when it is anonymous.
func From(ctx context.Context) *User {
	u, _ := ctx.Value(key{}).(*User)
	return u
}

// Require is the user of the running request, or a 401 Tars.Unauthorized when it is anonymous.
func Require(ctx context.Context) (*User, error) {
	if u := From(ctx); u != nil {
		return u, nil
	}
	return nil, core.NewUnauthorized("", "")
}

// ErrInvalidToken wraps every reason a token is refused; middleware answers it with 401 invalid_token.
var ErrInvalidToken = errors.New("invalid access token")

// KeySet resolves the verification key of a token by its kid.
type KeySet interface {
	Key(ctx context.Context, kid string) (*jose.JSONWebKey, error)
}

// Options configure a Verifier.
type Options struct {
	Issuer     string   // the token's iss, and where discovery starts
	Audience   []string // this service's audiences; a token for none of them is refused
	Algorithms []string // default ES256, or HS256 with Secret; none is always refused
	// Secret is a shared HS256 secret, for one service that issues and verifies its own tokens. No discovery then.
	Secret    []byte
	Keys      KeySet        // default: NewRemoteKeySet(Issuer, ...)
	ClockSkew time.Duration // default 60 s
	Now       func() time.Time
}

// Verifier checks access tokens.
type Verifier struct {
	o    Options
	algs []jose.SignatureAlgorithm
}

// NewVerifier is a verifier for o.
func NewVerifier(o Options) *Verifier {
	if len(o.Algorithms) == 0 {
		o.Algorithms = []string{"ES256"}
		if o.Secret != nil {
			o.Algorithms = []string{"HS256"}
		}
	}
	if o.ClockSkew == 0 {
		o.ClockSkew = 60 * time.Second
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Keys == nil && o.Secret == nil {
		o.Keys = NewRemoteKeySet(o.Issuer, "", nil)
	}
	v := &Verifier{o: o}
	for _, a := range o.Algorithms {
		if !strings.EqualFold(a, "none") {
			v.algs = append(v.algs, jose.SignatureAlgorithm(a))
		}
	}
	return v
}

var required = []string{"sub", "client_id", "jti", "iat", "exp"}

// Verify checks the signature, typ (at+jwt), iss, aud, nbf, exp and the required claims, and returns the user. A
// refused token is ErrInvalidToken; failing to reach the issuer is another error.
func (v *Verifier) Verify(ctx context.Context, token string) (*User, error) {
	invalid := func(format string, a ...any) error {
		return fmt.Errorf("%w: %s", ErrInvalidToken, fmt.Sprintf(format, a...))
	}
	tok, err := jwt.ParseSigned(token, v.algs)
	if err != nil {
		return nil, invalid("%v", err)
	}
	h := tok.Headers[0]
	if typ, _ := h.ExtraHeaders[jose.HeaderType].(string); !strings.EqualFold(strings.TrimPrefix(strings.ToLower(typ), "application/"), "at+jwt") {
		return nil, invalid("typ is %q, not at+jwt", typ)
	}
	var verifyKey any
	if v.o.Secret != nil {
		verifyKey = v.o.Secret
	} else {
		k, err := v.o.Keys.Key(ctx, h.KeyID)
		if err != nil {
			return nil, err
		}
		verifyKey = k
	}
	var std jwt.Claims
	claims := map[string]any{}
	if err := tok.Claims(verifyKey, &std, &claims); err != nil {
		return nil, invalid("%v", err)
	}
	if err := std.ValidateWithLeeway(jwt.Expected{Issuer: v.o.Issuer, AnyAudience: v.o.Audience, Time: v.o.Now()}, v.o.ClockSkew); err != nil {
		return nil, invalid("%v", err)
	}
	for _, c := range required {
		if _, ok := claims[c]; !ok {
			return nil, invalid("no %s claim", c)
		}
	}
	return FromClaims(claims), nil
}

// Authenticator finds the user of a request: nil for an anonymous one, ErrInvalidToken for a refused token.
type Authenticator func(r *http.Request) (*User, error)

// Bearer reads Authorization: Bearer <token>, or the cookie when named and there is no header.
func (v *Verifier) Bearer(cookie string) Authenticator {
	return func(r *http.Request) (*User, error) {
		var token string
		if a := strings.TrimSpace(r.Header.Get("Authorization")); a != "" {
			scheme, t, ok := strings.Cut(a, " ")
			t = strings.TrimSpace(t)
			if !ok || !strings.EqualFold(scheme, "Bearer") || t == "" || strings.ContainsAny(t, " \t") {
				return nil, fmt.Errorf("%w: the Authorization header is not a Bearer token", ErrInvalidToken)
			}
			token = t
		} else if cookie != "" {
			if c, err := r.Cookie(cookie); err == nil {
				token = c.Value
			}
		}
		if token == "" {
			return nil, nil
		}
		return v.Verify(r.Context(), token)
	}
}

// Middleware runs each request with its user (when it has one). A refused token is answered 401 with
// WWW-Authenticate: Bearer error="invalid_token" and a Problem Details body; anonymous requests go through (use
// Require in the handlers that need a user).
func Middleware(auth Authenticator, onError func(http.ResponseWriter, *http.Request, error)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			u, err := auth(r)
			if err != nil {
				if errors.Is(err, ErrInvalidToken) {
					w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
					err = &core.Error{Type: core.Unauthorized, Cause: err}
				}
				onError(w, r, err)
				return
			}
			if u != nil {
				r = r.WithContext(With(r.Context(), u))
			}
			next.ServeHTTP(w, r)
		})
	}
}
