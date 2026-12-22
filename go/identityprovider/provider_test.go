package identityprovider_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/leonardopottmayer/tars/go/identity"
	"github.com/leonardopottmayer/tars/go/identityprovider"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

func keyPEM(t *testing.T) string {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

type fixture struct {
	t      *testing.T
	srv    *httptest.Server
	idp    *identityprovider.Provider
	issuer string
}

// The example's sign-in is the X-Example-User header.
func exampleUser(r *http.Request) (*usercontext.User, error) {
	sub := r.Header.Get("X-Example-User")
	if sub == "" {
		return nil, nil
	}
	return &usercontext.User{ID: sub, Claims: map[string]any{"iat": float64(time.Now().Unix()), "amr": []any{"pwd"}}}, nil
}

func newFixture(t *testing.T, configure func(*identityprovider.Options)) *fixture {
	f := &fixture{t: t}
	var handler http.Handler
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(w, r) }))
	t.Cleanup(f.srv.Close)
	f.issuer = f.srv.URL
	tokens, err := identity.NewIssuer(identity.IssuerOptions{Issuer: f.issuer, Audience: []string{"tars"}, Keys: []identity.SigningKey{{KID: "k1", PrivateKeyPEM: keyPEM(t)}}})
	if err != nil {
		t.Fatal(err)
	}
	o := identityprovider.Options{
		Issuer: f.issuer, Tokens: tokens, Authenticate: exampleUser,
		LoginURL: "https://app.example/login", ConsentURL: "https://app.example/consent", DeviceURL: "https://app.example/device",
		FindAccount: func(_ context.Context, sub string) (map[string]any, error) {
			return map[string]any{"email": sub + "@example.com", "email_verified": true, "name": "User " + sub}, nil
		},
		Scopes:    []identityprovider.Scope{{Name: "notes:read", Description: "Read your notes"}},
		Resources: []identityprovider.Resource{{URI: "https://api.example", Scopes: []string{"notes:read"}}},
		Clients: []identityprovider.Client{
			{ID: "app", RedirectURIs: []string{"https://app.example/cb"}, GrantTypes: []string{"authorization_code", "refresh_token", identityprovider.DeviceCodeGrant}},
			{ID: "service", Secret: "service-secret", GrantTypes: []string{"client_credentials", identityprovider.TokenExchange}, Scope: "notes:read"},
			{ID: "first", RedirectURIs: []string{"https://first.example/cb"}, FirstParty: true},
		},
		Revocations: &identity.MemoryStore{},
	}
	if configure != nil {
		configure(&o)
	}
	f.idp, err = identityprovider.NewProvider(o)
	if err != nil {
		t.Fatal(err)
	}
	handler = f.idp
	return f
}

type browser struct {
	*http.Client
	user string
}

func (f *fixture) browser(user string) *browser {
	jar, _ := cookiejar.New(nil)
	return &browser{&http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, user}
}

func (b *browser) do(method, u string, body any) *http.Response {
	var r io.Reader
	if body != nil {
		j, _ := json.Marshal(body)
		r = strings.NewReader(string(j))
	}
	req, _ := http.NewRequest(method, u, r)
	req.Header.Set("X-Example-User", b.user)
	res, err := b.Client.Do(req)
	if err != nil {
		panic(err)
	}
	return res
}

func decode(res *http.Response) map[string]any {
	defer res.Body.Close()
	var m map[string]any
	json.NewDecoder(res.Body).Decode(&m)
	return m
}

// signIn follows the browser from u, signing in and consenting to grant when asked, to the first redirect outside
// the provider and the application's pages.
func (f *fixture) signIn(b *browser, u string, grant []string) *url.URL {
	f.t.Helper()
	for i := 0; i < 10; i++ {
		res := b.do("GET", u, nil)
		res.Body.Close()
		if res.StatusCode != http.StatusSeeOther {
			f.t.Fatalf("%s: %d", u, res.StatusCode)
		}
		loc, _ := url.Parse(res.Header.Get("Location"))
		if loc.Host != "app.example" {
			return loc
		}
		id := loc.Query().Get("interaction")
		if id == "" {
			return loc
		}
		described := decode(b.do("GET", f.issuer+"/connect/interactions/"+id, nil))
		prompt, _ := described["prompt"].(string)
		var body any = map[string]any{}
		if prompt == "consent" {
			body = map[string]any{"scopes": grant}
		}
		answer := decode(b.do("POST", f.issuer+"/connect/interactions/"+id+"/"+prompt, body))
		next, _ := answer["redirectTo"].(string)
		if next == "" {
			f.t.Fatal(answer)
		}
		for strings.HasPrefix(next, "https://app.example/consent") {
			id = strings.TrimPrefix(next, "https://app.example/consent?interaction=")
			answer = decode(b.do("POST", f.issuer+"/connect/interactions/"+id+"/consent", map[string]any{"scopes": grant}))
			next, _ = answer["redirectTo"].(string)
		}
		u = next
	}
	f.t.Fatal("too many redirects")
	return nil
}

func pkce() (string, string) {
	b := make([]byte, 32)
	rand.Read(b)
	v := base64.RawURLEncoding.EncodeToString(b)
	h := sha256.Sum256([]byte(v))
	return v, base64.RawURLEncoding.EncodeToString(h[:])
}

func (f *fixture) post(path string, form url.Values, auth func(*http.Request)) (*http.Response, map[string]any) {
	req, _ := http.NewRequest("POST", f.issuer+path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if auth != nil {
		auth(req)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		f.t.Fatal(err)
	}
	return res, decode(res)
}

func (f *fixture) authorizeURL(extra url.Values) (string, string) {
	verifier, challenge := pkce()
	q := url.Values{"response_type": {"code"}, "client_id": {"app"}, "redirect_uri": {"https://app.example/cb"}, "scope": {"openid email offline_access notes:read"},
		"state": {"s"}, "nonce": {"n"}, "resource": {"https://api.example"}, "code_challenge": {challenge}, "code_challenge_method": {"S256"}}
	for k, v := range extra {
		q[k] = v
	}
	return f.issuer + "/connect/authorize?" + q.Encode(), verifier
}

func (f *fixture) verifier(audience string) *usercontext.Verifier {
	return usercontext.NewVerifier(usercontext.Options{Issuer: f.issuer, Audience: []string{audience}})
}

func TestCodeFlow(t *testing.T) {
	f := newFixture(t, nil)
	ctx := t.Context()
	meta := decode(f.browser("").do("GET", f.issuer+"/.well-known/oauth-authorization-server", nil))
	if meta["issuer"] != f.issuer || meta["authorization_response_iss_parameter_supported"] != true {
		t.Fatal(meta)
	}
	b := f.browser("ana")
	u, verifier := f.authorizeURL(nil)
	back := f.signIn(b, u, []string{"openid", "email", "offline_access", "notes:read"})
	if back.Query().Get("state") != "s" || back.Query().Get("iss") != f.issuer || back.Query().Get("code") == "" {
		t.Fatal(back)
	}
	form := url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")}, "redirect_uri": {"https://app.example/cb"},
		"client_id": {"app"}, "code_verifier": {verifier}}
	res, tokens := f.post("/connect/token", form, nil)
	if res.StatusCode != 200 || res.Header.Get("Cache-Control") != "no-store" || tokens["token_type"] != "Bearer" {
		t.Fatal(res.StatusCode, tokens)
	}
	at := tokens["access_token"].(string)
	user, err := f.verifier("https://api.example").Verify(ctx, at)
	if err != nil || user.ID != "ana" || user.ClientID != "app" || user.Claims["scope"] != "openid email notes:read" || user.Claims["auth_time"] == nil {
		t.Fatal(user, err)
	}
	idt, _ := jwt.ParseSigned(tokens["id_token"].(string), []jose.SignatureAlgorithm{jose.ES256})
	var id map[string]any
	idt.UnsafeClaimsWithoutVerification(&id)
	if id["aud"] != "app" || id["nonce"] != "n" || id["email"] != nil || idt.Headers[0].ExtraHeaders["typ"] != "JWT" {
		t.Fatal(id)
	}
	req, _ := http.NewRequest("GET", f.issuer+"/connect/userinfo", nil)
	req.Header.Set("Authorization", "Bearer "+at)
	info, _ := http.DefaultClient.Do(req)
	if m := decode(info); m["sub"] != "ana" || m["email"] != "ana@example.com" || m["name"] != nil {
		t.Fatal(m)
	}

	// The code works once; the second use revokes what the first issued.
	if res, body := f.post("/connect/token", form, nil); res.StatusCode != 400 || body["error"] != "invalid_grant" {
		t.Fatal(res.StatusCode, body)
	}
	if res, _ := http.DefaultClient.Do(req); res.StatusCode != 401 {
		t.Fatal("the first use's access token still works", res.StatusCode)
	}

	// The browser has a session and the consent is remembered: no screen the second time.
	u, verifier = f.authorizeURL(url.Values{"prompt": {"none"}})
	back = f.signIn(b, u, nil)
	_, tokens = f.post("/connect/token", url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")},
		"redirect_uri": {"https://app.example/cb"}, "client_id": {"app"}, "code_verifier": {verifier}}, nil)
	rt, _ := tokens["refresh_token"].(string)
	if rt == "" {
		t.Fatal(tokens)
	}
	res, rotated := f.post("/connect/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {rt}, "client_id": {"app"}, "scope": {"openid notes:read"}}, nil)
	if res.StatusCode != 200 || rotated["refresh_token"] == rt || rotated["scope"] != "openid notes:read" {
		t.Fatal(res.StatusCode, rotated)
	}
	if res, body := f.post("/connect/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {rt}, "client_id": {"app"}}, nil); res.StatusCode != 400 || body["error"] != "invalid_grant" {
		t.Fatal("a used refresh token worked", body)
	}
	if res, _ := f.post("/connect/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {rotated["refresh_token"].(string)}, "client_id": {"app"}}, nil); res.StatusCode != 400 {
		t.Fatal("the family survived a reuse")
	}

	// prompt=none without a session.
	u, _ = f.authorizeURL(url.Values{"prompt": {"none"}})
	if back := f.signIn(f.browser("bea"), u, nil); back.Query().Get("error") != "login_required" {
		t.Fatal(back)
	}
	// An unknown redirect URI is never redirected to.
	u, _ = f.authorizeURL(url.Values{"redirect_uri": {"https://evil.example/cb"}})
	if res := b.do("GET", u, nil); res.StatusCode != 400 {
		t.Fatal(res.StatusCode)
	}
	// plain PKCE is refused, back at the client.
	u, _ = f.authorizeURL(url.Values{"code_challenge_method": {"plain"}})
	if back := f.signIn(b, u, nil); back.Query().Get("error") != "invalid_request" {
		t.Fatal(back)
	}
}

func TestInteractionsAreBoundToTheBrowser(t *testing.T) {
	f := newFixture(t, nil)
	u, _ := f.authorizeURL(nil)
	res := f.browser("ana").do("GET", u, nil)
	loc, _ := url.Parse(res.Header.Get("Location"))
	id := loc.Query().Get("interaction")
	if len(id) != 32 {
		t.Fatal(loc)
	}
	other := f.browser("ana")
	if res := other.do("GET", f.issuer+"/connect/interactions/"+id, nil); res.StatusCode != 404 || res.Header.Get("Content-Type") != "application/problem+json" {
		t.Fatal(res.StatusCode, res.Header)
	}
}

func TestAbortAndInvalidScopes(t *testing.T) {
	f := newFixture(t, nil)
	b := f.browser("ana")
	u, _ := f.authorizeURL(nil)
	res := b.do("GET", u, nil)
	loc, _ := url.Parse(res.Header.Get("Location"))
	id := loc.Query().Get("interaction")
	anon := &browser{b.Client, ""}
	if res := anon.do("POST", f.issuer+"/connect/interactions/"+id+"/login", map[string]any{}); res.StatusCode != 401 {
		t.Fatal(res.StatusCode)
	}
	next := decode(b.do("POST", f.issuer+"/connect/interactions/"+id+"/login", map[string]any{}))["redirectTo"].(string)
	if !strings.HasPrefix(next, "https://app.example/consent?interaction="+id) {
		t.Fatal(next)
	}
	if m := decode(b.do("GET", f.issuer+"/connect/interactions/"+id, nil)); m["prompt"] != "consent" || len(m["newScopes"].([]any)) != 4 {
		t.Fatal(m)
	}
	if res := b.do("POST", f.issuer+"/connect/interactions/"+id+"/consent", map[string]any{"scopes": []string{"admin"}}); res.StatusCode != 400 {
		t.Fatal(res.StatusCode)
	}
	next = decode(b.do("POST", f.issuer+"/connect/interactions/"+id+"/abort", map[string]any{}))["redirectTo"].(string)
	if back := f.signIn(b, next, nil); back.Query().Get("error") != "access_denied" || back.Query().Get("state") != "s" {
		t.Fatal(back)
	}
}

func TestClientCredentialsExchangeIntrospectRevoke(t *testing.T) {
	f := newFixture(t, nil)
	basic := func(r *http.Request) { r.SetBasicAuth("service", "service-secret") }
	if res, body := f.post("/connect/token", url.Values{"grant_type": {"client_credentials"}}, func(r *http.Request) { r.SetBasicAuth("service", "wrong") }); res.StatusCode != 401 || body["error"] != "invalid_client" || res.Header.Get("WWW-Authenticate") == "" {
		t.Fatal(res.StatusCode, body)
	}
	res, cc := f.post("/connect/token", url.Values{"grant_type": {"client_credentials"}, "scope": {"notes:read openid"}, "resource": {"https://api.example"}}, basic)
	if res.StatusCode != 200 || cc["scope"] != "notes:read" || cc["refresh_token"] != nil || cc["id_token"] != nil {
		t.Fatal(res.StatusCode, cc)
	}
	user, err := f.verifier("https://api.example").Verify(t.Context(), cc["access_token"].(string))
	if err != nil || user.ID != "service" {
		t.Fatal(user, err)
	}

	// Token exchange: the user's token, on behalf of the service.
	b := f.browser("ana")
	u, verifier := f.authorizeURL(nil)
	back := f.signIn(b, u, []string{"openid", "notes:read"})
	_, tokens := f.post("/connect/token", url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")},
		"redirect_uri": {"https://app.example/cb"}, "client_id": {"app"}, "code_verifier": {verifier}}, nil)
	res, ex := f.post("/connect/token", url.Values{"grant_type": {identityprovider.TokenExchange}, "subject_token": {tokens["access_token"].(string)},
		"subject_token_type": {identityprovider.AccessTokenType}, "resource": {"https://api.example"}, "scope": {"notes:read"}}, basic)
	if res.StatusCode != 200 || ex["issued_token_type"] != identityprovider.AccessTokenType || ex["refresh_token"] != nil {
		t.Fatal(res.StatusCode, ex)
	}
	exchanged, err := f.verifier("https://api.example").Verify(t.Context(), ex["access_token"].(string))
	if err != nil || exchanged.ID != "ana" || exchanged.ClientID != "service" || exchanged.Claims["act"].(map[string]any)["client_id"] != "service" {
		t.Fatal(exchanged, err)
	}

	_, active := f.post("/connect/introspect", url.Values{"token": {tokens["access_token"].(string)}}, basic)
	if active["active"] != true || active["sub"] != "ana" || active["client_id"] != "app" {
		t.Fatal(active)
	}
	if _, inactive := f.post("/connect/introspect", url.Values{"token": {"garbage"}}, basic); len(inactive) != 1 || inactive["active"] != false {
		t.Fatal(inactive)
	}
	if res, _ := f.post("/connect/introspect", url.Values{"token": {"x"}, "client_id": {"app"}}, nil); res.StatusCode != 401 {
		t.Fatal("a public client introspected")
	}
	if res, _ := f.post("/connect/revoke", url.Values{"token": {cc["access_token"].(string)}}, basic); res.StatusCode != 200 {
		t.Fatal(res.StatusCode)
	}
	if _, after := f.post("/connect/introspect", url.Values{"token": {cc["access_token"].(string)}}, basic); after["active"] != false {
		t.Fatal("a revoked token is active", after)
	}
}

func TestParDeviceAndRegistration(t *testing.T) {
	f := newFixture(t, func(o *identityprovider.Options) { o.RequirePAR = false })
	// PAR, with a registered confidential client.
	req, _ := http.NewRequest("POST", f.issuer+"/connect/register", strings.NewReader(`{"redirect_uris":["https://reg.example/cb"],"client_name":"Reg"}`))
	res, _ := http.DefaultClient.Do(req)
	reg := decode(res)
	id, secret := reg["client_id"].(string), reg["client_secret"].(string)
	if res.StatusCode != 201 || len(id) != 32 || len(secret) != 43 {
		t.Fatal(res.StatusCode, reg)
	}
	bad, _ := http.NewRequest("POST", f.issuer+"/connect/register", strings.NewReader(`{"redirect_uris":["https://x.example/cb"],"grant_types":["client_credentials"]}`))
	if res, _ := http.DefaultClient.Do(bad); res.StatusCode != 400 {
		t.Fatal("a registered client got client_credentials")
	}
	verifier, challenge := pkce()
	res, pushed := f.post("/connect/par", url.Values{"response_type": {"code"}, "redirect_uri": {"https://reg.example/cb"}, "scope": {"openid"}, "nonce": {"n"},
		"code_challenge": {challenge}, "code_challenge_method": {"S256"}, "state": {"p"}}, func(r *http.Request) { r.SetBasicAuth(id, secret) })
	if res.StatusCode != 201 || pushed["expires_in"] != 60.0 {
		t.Fatal(res.StatusCode, pushed)
	}
	b := f.browser("ana")
	u := f.issuer + "/connect/authorize?" + url.Values{"client_id": {id}, "request_uri": {pushed["request_uri"].(string)}}.Encode()
	back := f.signIn(b, u, []string{"openid"})
	if back.Query().Get("state") != "p" {
		t.Fatal(back)
	}
	res, tokens := f.post("/connect/token", url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")}, "redirect_uri": {"https://reg.example/cb"}, "code_verifier": {verifier}},
		func(r *http.Request) { r.SetBasicAuth(id, secret) })
	if res.StatusCode != 200 || tokens["id_token"] == nil {
		t.Fatal(res.StatusCode, tokens)
	}
	if res := b.do("GET", u, nil); res.StatusCode != 400 {
		t.Fatal("a request_uri worked twice")
	}

	// Device flow.
	res, dev := f.post("/connect/device", url.Values{"client_id": {"app"}, "scope": {"openid notes:read"}}, nil)
	if res.StatusCode != 200 || len(dev["user_code"].(string)) != 9 || dev["interval"] != 5.0 {
		t.Fatal(res.StatusCode, dev)
	}
	poll := url.Values{"grant_type": {identityprovider.DeviceCodeGrant}, "device_code": {dev["device_code"].(string)}, "client_id": {"app"}}
	if _, body := f.post("/connect/token", poll, nil); body["error"] != "authorization_pending" {
		t.Fatal(body)
	}
	if _, body := f.post("/connect/token", poll, nil); body["error"] != "slow_down" {
		t.Fatal(body)
	}
	done := f.signIn(f.browser("bea"), dev["verification_uri_complete"].(string), []string{"openid", "notes:read"})
	if done.String() != "https://app.example/device?result=approved" {
		t.Fatal(done)
	}
	if res, body := f.post("/connect/token", poll, nil); res.StatusCode != 200 || body["access_token"] == nil {
		t.Fatal(body)
	}
	if loc := f.signIn(f.browser("bea"), f.issuer+"/connect/verify?user_code=BBBB-BBBB", nil); loc.String() != "https://app.example/device?error=invalid_user_code" {
		t.Fatal(loc)
	}
}

func TestDPoP(t *testing.T) {
	f := newFixture(t, nil)
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	proof := func(method, u, at string) string {
		signer, _ := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: key},
			(&jose.SignerOptions{EmbedJWK: true}).WithType("dpop+jwt"))
		claims := map[string]any{"jti": fmt.Sprint(time.Now().UnixNano()), "htm": method, "htu": u, "iat": time.Now().Unix()}
		if at != "" {
			h := sha256.Sum256([]byte(at))
			claims["ath"] = base64.RawURLEncoding.EncodeToString(h[:])
		}
		s, _ := jwt.Signed(signer).Claims(claims).Serialize()
		return s
	}
	b := f.browser("ana")
	u, verifier := f.authorizeURL(nil)
	back := f.signIn(b, u, []string{"openid", "notes:read"})
	res, tokens := f.post("/connect/token", url.Values{"grant_type": {"authorization_code"}, "code": {back.Query().Get("code")},
		"redirect_uri": {"https://app.example/cb"}, "client_id": {"app"}, "code_verifier": {verifier}},
		func(r *http.Request) { r.Header.Set("DPoP", proof("POST", f.issuer+"/connect/token", "")) })
	if res.StatusCode != 200 || tokens["token_type"] != "DPoP" {
		t.Fatal(res.StatusCode, tokens)
	}
	at := tokens["access_token"].(string)
	call := func(scheme, dpop string) int {
		req, _ := http.NewRequest("GET", f.issuer+"/connect/userinfo", nil)
		req.Header.Set("Authorization", scheme+" "+at)
		if dpop != "" {
			req.Header.Set("DPoP", dpop)
		}
		res, _ := http.DefaultClient.Do(req)
		return res.StatusCode
	}
	if call("Bearer", "") != 401 {
		t.Fatal("a DPoP-bound token worked as Bearer")
	}
	p := proof("GET", f.issuer+"/connect/userinfo", at)
	if call("DPoP", p) != 200 || call("DPoP", p) != 401 {
		t.Fatal("the proof did not work exactly once")
	}
}

func TestPrivateKeyJWTAndMutualTLS(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "partner", Organization: []string{"Acme"}},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, _ := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	header := ":" + base64.StdEncoding.EncodeToString(der) + ":"
	f := newFixture(t, func(o *identityprovider.Options) {
		o.TrustClientCertHeader = true
		o.Clients = append(o.Clients,
			identityprovider.Client{ID: "jwt", TokenEndpointAuthMethod: "private_key_jwt", GrantTypes: []string{"client_credentials"},
				JWKS: &jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "c1"}}}},
			identityprovider.Client{ID: "mtls", TokenEndpointAuthMethod: "tls_client_auth", TLSClientAuthSubjectDN: "CN=partner,O=Acme", GrantTypes: []string{"client_credentials"}})
	})
	assertion := func(jti string) string {
		signer, _ := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: jose.JSONWebKey{Key: key, KeyID: "c1"}}, nil)
		s, _ := jwt.Signed(signer).Claims(jwt.Claims{Issuer: "jwt", Subject: "jwt", Audience: jwt.Audience{f.issuer + "/connect/token"}, ID: jti,
			Expiry: jwt.NewNumericDate(time.Now().Add(time.Minute))}).Serialize()
		return s
	}
	form := url.Values{"grant_type": {"client_credentials"}, "client_assertion_type": {"urn:ietf:params:oauth:client-assertion-type:jwt-bearer"}, "client_assertion": {assertion("a1")}}
	if res, body := f.post("/connect/token", form, nil); res.StatusCode != 200 {
		t.Fatal(res.StatusCode, body)
	}
	if res, _ := f.post("/connect/token", form, nil); res.StatusCode != 401 {
		t.Fatal("an assertion worked twice")
	}
	res, body := f.post("/connect/token", url.Values{"grant_type": {"client_credentials"}, "client_id": {"mtls"}}, func(r *http.Request) { r.Header.Set("Client-Cert", header) })
	if res.StatusCode != 200 {
		t.Fatal(res.StatusCode, body)
	}
	user, err := f.verifier("tars").Verify(t.Context(), body["access_token"].(string))
	cert, _ := x509.ParseCertificate(der)
	if err != nil || user.Claims["cnf"].(map[string]any)["x5t#S256"] != identityprovider.CertificateThumbprint(cert) {
		t.Fatal(user, err)
	}
	if res, _ := f.post("/connect/token", url.Values{"grant_type": {"client_credentials"}, "client_id": {"mtls"}}, nil); res.StatusCode != 401 {
		t.Fatal("mtls without a certificate")
	}
}
