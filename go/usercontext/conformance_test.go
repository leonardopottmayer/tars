package usercontext_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

func TestTokenVectors(t *testing.T) {
	var v struct {
		Issuer, Audience string
		Now              int64
		ClockSkewSeconds int
		Algorithms       []string
		Jwks             jose.JSONWebKeySet
		Cases            []struct {
			Reason, Token, Sub string
			Fails              bool
		}
	}
	conformance.Load(t, "tokens", &v)
	verifier := usercontext.NewVerifier(usercontext.Options{
		Issuer: v.Issuer, Audience: []string{v.Audience}, Algorithms: v.Algorithms,
		ClockSkew: time.Duration(v.ClockSkewSeconds) * time.Second, Keys: usercontext.StaticKeySet(v.Jwks),
		Now: func() time.Time { return time.Unix(v.Now, 0) },
	})
	for _, c := range v.Cases {
		u, err := verifier.Verify(context.Background(), c.Token)
		if c.Fails {
			if err == nil || !errors.Is(err, usercontext.ErrInvalidToken) {
				t.Errorf("%s: accepted (%v)", c.Reason, err)
			}
			continue
		}
		if err != nil || u.ID != c.Sub {
			t.Errorf("%s: %v", c.Reason, err)
		}
	}
}
