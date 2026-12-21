package main

import (
	"bytes"
	"compress/flate"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/beevik/etree"
	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/leonardopottmayer/tars/go/saml/xmldsig"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

// browser keeps cookies and doesn't follow redirects; the example's sign-in is the X-Example-User header.
type browser struct {
	c    *http.Client
	user string
}

func newBrowser(user string) *browser {
	jar, _ := cookiejar.New(nil)
	return &browser{&http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, user}
}

func (b *browser) do(t *testing.T, method, u string, body string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, u, strings.NewReader(body))
	req.Header.Set("X-Example-User", b.user)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := b.c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// signIn follows the browser from u, signing in and consenting to openid and email when asked, until a redirect
// that until accepts (its URL is returned) or a page (returned as the response).
func (b *browser) signIn(t *testing.T, u string, until func(string) bool) (string, *http.Response) {
	t.Helper()
	for range 12 {
		res := b.do(t, "GET", u, "")
		if res.StatusCode < 300 || res.StatusCode >= 400 {
			return "", res
		}
		res.Body.Close()
		next, _ := url.Parse(u)
		loc, _ := next.Parse(res.Header.Get("Location"))
		if until(loc.String()) {
			return loc.String(), nil
		}
		for loc.Host == "app.example" {
			base := next.Scheme + "://" + next.Host
			id := loc.Query().Get("interaction")
			var described struct{ Prompt string }
			r := b.do(t, "GET", base+"/connect/interactions/"+id, "")
			json.NewDecoder(r.Body).Decode(&described)
			body := "{}"
			if described.Prompt == "consent" {
				body = `{"scopes":["openid","email"]}`
			}
			r = b.do(t, "POST", base+"/connect/interactions/"+id+"/"+described.Prompt, body)
			var answer struct{ RedirectTo string }
			json.NewDecoder(r.Body).Decode(&answer)
			if r.StatusCode != 200 {
				t.Fatal(r.StatusCode)
			}
			loc, _ = next.Parse(answer.RedirectTo)
		}
		u = loc.String()
	}
	t.Fatal("too many redirects")
	return "", nil
}

type tokens struct {
	AccessToken string `json:"access_token"`
	IDToken     string `json:"id_token"`
}

// codeFlow runs the authorization code flow with PKCE against issuer, to the tokens.
func codeFlow(t *testing.T, issuer, client, redirect, resource, user string) tokens {
	t.Helper()
	b := make([]byte, 32)
	rand.Read(b)
	verifier := base64.RawURLEncoding.EncodeToString(b)
	h := sha256.Sum256([]byte(verifier))
	q := url.Values{"response_type": {"code"}, "client_id": {client}, "redirect_uri": {redirect}, "scope": {"openid email"}, "state": {"s"}, "nonce": {"n"},
		"resource": {resource}, "code_challenge": {base64.RawURLEncoding.EncodeToString(h[:])}, "code_challenge_method": {"S256"}}
	back, _ := newBrowser(user).signIn(t, issuer+"/connect/authorize?"+q.Encode(), func(l string) bool { return strings.HasPrefix(l, redirect) })
	u, _ := url.Parse(back)
	res, err := http.PostForm(issuer+"/connect/token", url.Values{"grant_type": {"authorization_code"}, "code": {u.Query().Get("code")}, "redirect_uri": {redirect},
		"client_id": {client}, "code_verifier": {verifier}, "resource": {resource}})
	if err != nil || res.StatusCode != 200 {
		body, _ := io.ReadAll(res.Body)
		t.Fatal(err, string(body))
	}
	var out tokens
	json.NewDecoder(res.Body).Decode(&out)
	return out
}

var fieldRe = regexp.MustCompile(`name="(\w+)" value="([^"]*)"`)
var actionRe = regexp.MustCompile(`action="([^"]+)"`)

// postedForm is the SAML form a page posts on load.
func postedForm(t *testing.T, res *http.Response) map[string]string {
	t.Helper()
	body, _ := io.ReadAll(res.Body)
	if res.StatusCode != 200 {
		t.Fatal(res.StatusCode, string(body))
	}
	fields := map[string]string{"action": html.UnescapeString(actionRe.FindStringSubmatch(string(body))[1])}
	for _, m := range fieldRe.FindAllStringSubmatch(string(body), -1) {
		fields[m[1]] = html.UnescapeString(m[2])
	}
	return fields
}

func TestCodeFlow(t *testing.T) {
	var app http.Handler
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { app.ServeHTTP(w, r) }))
	defer srv.Close()
	app, _ = newApp(srv.URL, "http://127.0.0.1:1")
	tk := codeFlow(t, srv.URL, clientID, redirectURI, resource, "ana")
	user, err := usercontext.NewVerifier(usercontext.Options{Issuer: srv.URL, Audience: []string{resource}}).Verify(t.Context(), tk.AccessToken)
	if err != nil || user.ID != "ana" || user.ClientID != clientID {
		t.Fatal(user, err)
	}
}

func freePort(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

// Tars for .NET and Tars for Go as each other's identity provider: tokens of each verified by the other, and SAML
// responses of each read by an SP of the other language (spec/saml.md). The .NET example
// (dotnet/examples/Pottmayer.Tars.Examples.IdentityProvider) runs from its build, named by
// TARS_DOTNET_IDENTITY_PROVIDER_EXAMPLE (the path to its .dll). Without it, the test is skipped.
func TestInteropDotnet(t *testing.T) {
	dll := os.Getenv("TARS_DOTNET_IDENTITY_PROVIDER_EXAMPLE")
	if dll == "" {
		t.Skip("TARS_DOTNET_IDENTITY_PROVIDER_EXAMPLE is not set")
	}
	goBase, dotnetBase := "http://"+freePort(t), "http://"+freePort(t)
	app, err := newApp(goBase, dotnetBase)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Addr: strings.TrimPrefix(goBase, "http://"), Handler: app}
	go srv.ListenAndServe()
	defer srv.Close()
	cmd := exec.Command("dotnet", dll)
	cmd.Dir = filepath.Dir(dll)
	cmd.Env = append(os.Environ(), "ASPNETCORE_URLS="+dotnetBase, "Tars__Security__Identity__Jwt__Issuer="+dotnetBase+"/", "Example__NodeIssuer="+goBase)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	for i := 0; ; i++ {
		if res, err := http.Get(dotnetBase + "/.well-known/openid-configuration"); err == nil && res.StatusCode == 200 {
			break
		}
		if i > 120 {
			t.Fatal("the .NET example did not start")
		}
		time.Sleep(500 * time.Millisecond)
	}

	t.Run("a .NET provider token is verified by Go", func(t *testing.T) {
		tk := codeFlow(t, dotnetBase, "node-app", "https://node-app.example/cb", "https://node-api.example", "ana")
		user, err := usercontext.NewVerifier(usercontext.Options{Issuer: dotnetBase + "/", Audience: []string{"https://node-api.example"}}).Verify(t.Context(), tk.AccessToken)
		if err != nil || user.ID != "ana" || user.ClientID != "node-app" {
			t.Fatal(user, err)
		}
		var discovery struct {
			JWKSURI string `json:"jwks_uri"`
		}
		res, _ := http.Get(dotnetBase + "/.well-known/openid-configuration")
		json.NewDecoder(res.Body).Decode(&discovery)
		res, _ = http.Get(discovery.JWKSURI)
		var keys jose.JSONWebKeySet
		json.NewDecoder(res.Body).Decode(&keys)
		id, _ := jwt.ParseSigned(tk.IDToken, []jose.SignatureAlgorithm{jose.ES256})
		var claims jwt.Claims
		var extra map[string]any
		if err := id.Claims(keys.Key(id.Headers[0].KeyID)[0].Public(), &claims, &extra); err != nil || claims.Subject != "ana" || extra["nonce"] != "n" ||
			claims.Issuer != dotnetBase+"/" || !claims.Audience.Contains("node-app") {
			t.Fatal(claims, extra, err)
		}
		req, _ := http.NewRequest("GET", dotnetBase+"/connect/userinfo", nil)
		req.Header.Set("Authorization", "Bearer "+tk.AccessToken)
		res, _ = http.DefaultClient.Do(req)
		var info map[string]any
		json.NewDecoder(res.Body).Decode(&info)
		if res.StatusCode != 200 || info["sub"] != "ana" || info["email"] != "ana@example.com" {
			t.Fatal(res.StatusCode, info)
		}
	})

	t.Run("a Go provider token is verified by .NET", func(t *testing.T) {
		tk := codeFlow(t, goBase, clientID, redirectURI, resource, "bea")
		req, _ := http.NewRequest("GET", dotnetBase+"/api/me", nil)
		req.Header.Set("Authorization", "Bearer "+tk.AccessToken)
		res, _ := http.DefaultClient.Do(req)
		var me map[string]any
		json.NewDecoder(res.Body).Decode(&me)
		if res.StatusCode != 200 || me["sub"] != "bea" || me["client_id"] != clientID {
			t.Fatal(res.StatusCode, me)
		}
	})

	t.Run("a .NET SAML response is read by Go", func(t *testing.T) {
		res, _ := http.Get(dotnetBase + "/saml/metadata")
		meta := etree.NewDocument()
		meta.ReadFrom(res.Body)
		certificate := meta.FindElement("//X509Certificate").Text()
		certPEM := "-----BEGIN CERTIFICATE-----\n" + strings.Join(strings.Fields(certificate), "") + "\n-----END CERTIFICATE-----\n"
		sso := meta.FindElement("//SingleSignOnService[@Binding='urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect']").SelectAttrValue("Location", "")
		request := fmt.Sprintf(`<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_go1" Version="2.0" IssueInstant="%s" Destination="%s" AssertionConsumerServiceURL="https://node-sp.example/saml/acs"><saml:Issuer>https://node-sp.example/saml</saml:Issuer></samlp:AuthnRequest>`,
			time.Now().UTC().Format(time.RFC3339), sso)
		var deflated bytes.Buffer
		w, _ := flate.NewWriter(&deflated, flate.DefaultCompression)
		w.Write([]byte(request))
		w.Close()
		_, page := newBrowser("cai").signIn(t, sso+"?"+url.Values{"SAMLRequest": {base64.StdEncoding.EncodeToString(deflated.Bytes())}}.Encode(), func(string) bool { return false })
		form := postedForm(t, page)
		if form["action"] != "https://node-sp.example/saml/acs" {
			t.Fatal(form)
		}
		doc := etree.NewDocument()
		raw, _ := base64.StdEncoding.DecodeString(form["SAMLResponse"])
		doc.ReadFromBytes(raw)
		assertion := doc.Root().FindElement("./Assertion")
		alone := etree.NewDocument()
		alone.SetRoot(assertion.Copy())
		for _, ns := range doc.Root().Attr {
			if ns.Space == "xmlns" && alone.Root().SelectAttr("xmlns:"+ns.Key) == nil {
				alone.Root().CreateAttr("xmlns:"+ns.Key, ns.Value)
			}
		}
		s, _ := alone.WriteToString()
		if !xmldsig.Verify(s, certPEM) {
			t.Fatal("the .NET assertion's signature does not verify")
		}
		if assertion.FindElement("./Subject/NameID").Text() != "cai@example.com" ||
			assertion.FindElement("./AttributeStatement/Attribute[@Name='name']/AttributeValue").Text() != "User cai" {
			t.Fatal(string(raw))
		}
	})

	t.Run("a Go SAML response is read by ITfoxtec (.NET)", func(t *testing.T) {
		_, page := newBrowser("dee").signIn(t, dotnetBase+"/sp/login", func(string) bool { return false })
		form := postedForm(t, page)
		if form["action"] != dotnetBase+"/sp/acs" {
			t.Fatal(form)
		}
		res, _ := http.PostForm(form["action"], url.Values{"SAMLResponse": {form["SAMLResponse"]}, "RelayState": {form["RelayState"]}})
		var acs struct {
			NameID     string            `json:"nameId"`
			RelayState string            `json:"relayState"`
			Attributes map[string]string `json:"attributes"`
		}
		body, _ := io.ReadAll(res.Body)
		json.Unmarshal(body, &acs)
		if res.StatusCode != 200 || acs.NameID != "dee@example.com" || acs.RelayState != "/home" || acs.Attributes["name"] != "User dee" {
			t.Fatal(res.StatusCode, string(body))
		}
	})
}
