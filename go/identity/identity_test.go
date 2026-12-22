package identity_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/identity"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"github.com/leonardopottmayer/tars/go/web"
)

func p256PEM(t *testing.T) string {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

func TestRefreshTokens(t *testing.T) {
	ctx := context.Background()
	rt := &identity.RefreshTokens{Store: &identity.MemoryStore{}}
	token, _, _ := rt.Issue(ctx, "u1", map[string]any{"role": "admin"}, nil)
	other, _, _ := rt.Issue(ctx, "u1", nil, nil)
	p, rotate, err := rt.Consume(ctx, token)
	if err != nil || p == nil || !rotate || p.Subject != "u1" || p.Claims["role"] != "admin" {
		t.Fatal(p, rotate, err)
	}
	if p, _, _ := rt.Consume(ctx, token); p != nil {
		t.Fatal("a refresh token was used twice")
	}
	if p, _, _ := rt.Consume(ctx, other); p != nil {
		t.Fatal("reuse did not revoke the subject's other tokens")
	}
	if p, _, _ := rt.Consume(ctx, "garbage"); p != nil {
		t.Fatal("garbage accepted")
	}
	if !strings.EqualFold(identity.HashSecret("x"), "2D711642B726B04401627CA9FBAC32F5C8530FB1903CC4DB02258717921A4881") {
		t.Fatal(identity.HashSecret("x"))
	}
}

// The endpoints end to end: password sign-in, the token verified through discovery and JWKS, refresh, sign-out with
// revocation, magic links.
func TestEndpoints(t *testing.T) {
	ctx := context.Background()
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	defer srv.Close()
	issuer, err := identity.NewIssuer(identity.IssuerOptions{Issuer: srv.URL + "/auth", Audience: []string{"api"}, Keys: []identity.SigningKey{{KID: "k1", PrivateKeyPEM: p256PEM(t)}}})
	if err != nil {
		t.Fatal(err)
	}
	store := &identity.MemoryStore{}
	var sentLink string
	e := &identity.Endpoints{
		Issuer:  issuer,
		Refresh: &identity.RefreshTokens{Store: store},
		Password: func(_ context.Context, user, pass string) (*identity.AuthenticationResult, error) {
			if user == "ana" && pass == "secret" {
				return &identity.AuthenticationResult{Subject: "u1", Claims: map[string]any{"tenant_key": "acme"}}, nil
			}
			return nil, nil
		},
		MagicLink: &identity.MagicLinkOptions{
			Links:   &identity.MagicLinks{Store: &identity.MemoryLinks{}},
			BaseURL: "https://app.example.com/magic",
			Send:    func(_ context.Context, _, link string, _ time.Time) error { sentLink = link; return nil },
			Resolve: func(_ context.Context, p map[string]any) (*identity.AuthenticationResult, error) {
				return &identity.AuthenticationResult{Subject: p["target"].(string)}, nil
			},
		},
		Revocation: store,
	}
	verifier := usercontext.NewVerifier(usercontext.Options{Issuer: srv.URL + "/auth", Audience: []string{"api"}})
	auth := identity.RevocationCheck(verifier.Bearer(""), store)
	mux.Handle("/", usercontext.Middleware(auth, web.Options{}.WriteError)(e.Handler()))
	mux.Handle("GET /me", usercontext.Middleware(auth, web.Options{}.WriteError)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := usercontext.From(r.Context())
		if u == nil {
			w.WriteHeader(401)
			return
		}
		_ = web.JSON(w, 200, map[string]string{"id": u.ID, "tenant": u.TenantKey})
	})))

	call := func(method, path, body string, headers map[string]string) *http.Response {
		req, _ := http.NewRequestWithContext(ctx, method, srv.URL+path, strings.NewReader(body))
		req.Header.Set("content-type", "application/json")
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	if res := call("POST", "/identity/sign-in/password", `{"username":"ana","password":"wrong"}`, nil); res.StatusCode != 401 || res.Header.Get("www-authenticate") != "Bearer" {
		t.Fatal(res.Status)
	}
	if res := call("POST", "/identity/sign-in/password", `{}`, nil); res.StatusCode != 422 && res.StatusCode != 400 {
		t.Fatal(res.Status)
	}
	res := call("POST", "/identity/sign-in/password", `{"username":"ana","password":"secret"}`, nil)
	bearer, refresh := res.Header.Get("authorization"), res.Header.Get("x-refresh-token")
	if res.StatusCode != 200 || !strings.HasPrefix(bearer, "Bearer ") || refresh == "" || res.Header.Get("cache-control") != "no-store" {
		t.Fatal(res.Status, res.Header)
	}
	var me struct{ ID, Tenant string }
	res = call("GET", "/me", "", map[string]string{"authorization": bearer})
	_ = json.NewDecoder(res.Body).Decode(&me)
	if me.ID != "u1" || me.Tenant != "acme" {
		t.Fatalf("me %+v (%s)", me, res.Status)
	}
	if res := call("GET", "/auth/.well-known/jwks.json", "", nil); res.Header.Get("content-type") != "application/jwk-set+json" {
		t.Fatal(res.Header)
	}

	res = call("POST", "/identity/refresh", "", map[string]string{"x-refresh-token": refresh})
	if res.StatusCode != 200 || res.Header.Get("x-refresh-token") == "" || res.Header.Get("x-refresh-token") == refresh {
		t.Fatal("refresh:", res.Status)
	}
	newBearer, newRefresh := res.Header.Get("authorization"), res.Header.Get("x-refresh-token")

	if res := call("POST", "/identity/sign-out", "", map[string]string{"authorization": newBearer, "x-refresh-token": newRefresh}); res.StatusCode != 200 {
		t.Fatal("sign-out:", res.Status)
	}
	if res := call("GET", "/me", "", map[string]string{"authorization": newBearer}); res.StatusCode != 401 {
		t.Fatal("a signed-out token still works:", res.Status)
	}
	if res := call("POST", "/identity/refresh", "", map[string]string{"x-refresh-token": newRefresh}); res.StatusCode != 401 {
		t.Fatal("a revoked refresh token still works:", res.Status)
	}

	if res := call("POST", "/identity/sign-in/magic-link/request", `{"target":"bob","returnUrl":"//evil.example.com"}`, nil); res.StatusCode/100 != 4 {
		t.Fatal("an open redirect was accepted:", res.Status)
	}
	if res := call("POST", "/identity/sign-in/magic-link/request", `{"target":"bob","returnUrl":"/home"}`, nil); res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
	u, _ := url.Parse(sentLink)
	token := u.Query().Get("token")
	if res := call("POST", "/identity/sign-in/magic-link/consume", `{"token":"`+token+`"}`, nil); res.StatusCode != 200 {
		t.Fatal("magic link:", res.Status)
	}
	if res := call("POST", "/identity/sign-in/magic-link/consume", `{"token":"`+token+`"}`, nil); res.StatusCode != 401 {
		t.Fatal("a magic link was used twice:", res.Status)
	}
}

func TestIssuerOptions(t *testing.T) {
	if _, err := identity.NewIssuer(identity.IssuerOptions{Issuer: "x", Audience: []string{"a"}, Secret: "short"}); err == nil {
		t.Fatal("a short secret was accepted")
	}
	i, err := identity.NewIssuer(identity.IssuerOptions{Issuer: "x", Audience: []string{"a"}, Secret: strings.Repeat("s", 32)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := i.Discovery(); err == nil {
		t.Fatal("HS256 published discovery")
	}
	tok, _ := i.Issue(identity.AuthenticationResult{Subject: "u"})
	v := usercontext.NewVerifier(usercontext.Options{Issuer: "x", Audience: []string{"a"}, Secret: []byte(strings.Repeat("s", 32))})
	if u, err := v.Verify(context.Background(), tok.AccessToken); err != nil || u.ID != "u" || u.ClientID != "tars" {
		t.Fatal(u, err)
	}
}
