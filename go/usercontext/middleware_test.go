package usercontext_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"github.com/leonardopottmayer/tars/go/web"
)

func sign(t *testing.T, key any, alg jose.SignatureAlgorithm, kid, iss string) string {
	opts := (&jose.SignerOptions{}).WithType("at+jwt").WithHeader("kid", kid)
	s, err := jose.NewSigner(jose.SigningKey{Algorithm: alg, Key: key}, opts)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	tok, err := jwt.Signed(s).Claims(map[string]any{
		"iss": iss, "aud": "orders-api", "sub": "user-1", "client_id": "web", "jti": "0123456789abcdef0123456789abcdef",
		"iat": now.Unix(), "exp": now.Add(time.Minute).Unix(), "scope": "a b", "tenant_key": "acme",
	}).Serialize()
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func TestDiscoveryAndMiddleware(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	var issuer string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]string{"issuer": issuer, "jwks_uri": issuer + "/jwks"})
		case "/jwks":
			_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "ES256", Use: "sig"}}})
		}
	}))
	defer srv.Close()
	issuer = srv.URL

	v := usercontext.NewVerifier(usercontext.Options{Issuer: issuer, Audience: []string{"orders-api"}})
	h := usercontext.Middleware(v.Bearer(""), web.Options{}.WriteError)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, err := usercontext.Require(r.Context())
		if err != nil {
			web.Options{}.WriteError(w, r, err)
			return
		}
		_, _ = w.Write([]byte(u.ID + "/" + u.TenantKey))
	}))
	call := func(auth string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/", nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	if rec := call("Bearer " + sign(t, key, jose.ES256, "k1", issuer)); rec.Code != 200 || rec.Body.String() != "user-1/acme" {
		t.Fatal(rec.Code, rec.Body)
	}
	if rec := call("Bearer " + sign(t, key, jose.ES256, "k1", "https://other")); rec.Code != 401 || rec.Header().Get("WWW-Authenticate") == "" {
		t.Fatal(rec.Code, rec.Body)
	}
	if rec := call("Basic abc"); rec.Code != 401 {
		t.Fatal(rec.Code)
	}
	if rec := call(""); rec.Code != 401 || rec.Header().Get("WWW-Authenticate") != "" {
		t.Fatal(rec.Code, rec.Header())
	}
}
