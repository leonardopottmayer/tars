package identityprovider

import (
	"context"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/web"
)

// authRequest is a checked authorization request.
type authRequest struct {
	ClientID, RedirectURI, State, Nonce, Challenge, ResponseMode, Prompt string
	Scopes, Resources                                                    []string
	MaxAge                                                               *int64
}

// Login is who signed in, when and how: what a code, a session or an interaction carries.
type Login struct {
	Subject  string   `json:"sub"`
	AuthTime int64    `json:"auth_time"`
	AMR      []string `json:"amr,omitempty"`
}

type interactionRecord struct {
	ID      string      `json:"id"`
	Device  string      `json:"device,omitempty"` // the device code's hash, for the device flow
	Request authRequest `json:"request"`
	Browser string      `json:"browser"` // the hash of the browser's cookie
	Prompt  string      `json:"prompt"`
	Login   *Login      `json:"login,omitempty"`
	Granted []string    `json:"granted,omitempty"`
	Error   string      `json:"error,omitempty"`
}

type codeRecord struct {
	Request authRequest `json:"request"`
	Login   Login       `json:"login"`
	Scopes  []string    `json:"scopes"`
	Family  string      `json:"family"`
}

const (
	sessionCookie     = "tars_session"
	interactionCookie = "tars_interaction"
)

func (p *Provider) setCookie(w http.ResponseWriter, name, value string, ttl time.Duration) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", HttpOnly: true, Secure: p.secure, SameSite: http.SameSiteLaxMode, MaxAge: int(ttl / time.Second)})
}

// session is the login the browser's session cookie stands for, if any.
func (p *Provider) session(r *http.Request) *Login {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return nil
	}
	var l Login
	if ok, _ := p.o.Store.Get(r.Context(), "session:"+hashed(c.Value), &l); !ok {
		return nil
	}
	return &l
}

// browser is the browser's interaction cookie, set when missing.
func (p *Provider) browser(w http.ResponseWriter, r *http.Request) string {
	if c, err := r.Cookie(interactionCookie); err == nil && c.Value != "" {
		return c.Value
	}
	v := random(32)
	p.setCookie(w, interactionCookie, v, 0)
	return v
}

// showError answers an authorization error that must not be redirected: the client or its redirect URI is not
// trusted yet.
func (p *Provider) showError(w http.ResponseWriter, code, description string) {
	p.writeJSON(w, 400, map[string]string{"error": code, "error_description": description}, "no-store")
}

// respond sends the browser back to the client with the answer (code or error), state and iss (RFC 9207).
func (p *Provider) respond(w http.ResponseWriter, r *http.Request, a authRequest, values map[string]string) {
	values["iss"] = p.o.Issuer
	if a.State != "" {
		values["state"] = a.State
	}
	if a.ResponseMode == "form_post" {
		var b strings.Builder
		b.WriteString(`<!DOCTYPE html><html><body onload="document.forms[0].submit()"><form method="post" action="` + html.EscapeString(a.RedirectURI) + `">`)
		for k, v := range values {
			b.WriteString(`<input type="hidden" name="` + html.EscapeString(k) + `" value="` + html.EscapeString(v) + `">`)
		}
		b.WriteString(`<noscript><button>Continue</button></noscript></form></body></html>`)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		io.WriteString(w, b.String())
		return
	}
	u, _ := url.Parse(a.RedirectURI)
	q := u.Query()
	for k, v := range values {
		q.Set(k, v)
	}
	u.RawQuery = q.Encode()
	http.Redirect(w, r, u.String(), http.StatusSeeOther)
}

// knownScope is a scope the provider can grant: an OpenID scope, an application scope, or a resource's.
func (p *Provider) knownScope(s string) bool {
	if _, ok := p.catalog[s]; ok {
		return true
	}
	for _, scopes := range p.resources {
		if slices.Contains(scopes, s) {
			return true
		}
	}
	return false
}

// checkResources validates resource indicators (RFC 8707).
func (p *Provider) checkResources(resources []string) *oauthError {
	for _, r := range resources {
		if _, ok := p.resources[r]; !ok || r == "" {
			return fail(400, "invalid_target", "%s is not a resource this provider knows.", r)
		}
	}
	return nil
}

// trustedClient finds the client and checks the redirect URI: errors here are shown, never redirected.
func (p *Provider) trustedClient(ctx context.Context, q url.Values) (*Client, string, *oauthError) {
	c, err := p.findClient(ctx, q.Get("client_id"))
	if err != nil {
		return nil, "", fail(500, "server_error", "The client could not be loaded.")
	}
	if c == nil {
		return nil, "", fail(400, "invalid_client", "The client is unknown.")
	}
	redirect := q.Get("redirect_uri")
	if redirect == "" || !slices.ContainsFunc(c.RedirectURIs, func(u string) bool { return RedirectURIMatches(u, redirect) }) {
		return nil, "", invalidRequest("redirect_uri is missing or not registered for the client.")
	}
	return c, redirect, nil
}

// parseAuthorization checks the rest of the request; its errors go back to the client.
func (p *Provider) parseAuthorization(c *Client, redirect string, q url.Values) (authRequest, *oauthError) {
	a := authRequest{ClientID: c.ID, RedirectURI: redirect, State: q.Get("state"), Nonce: q.Get("nonce"), Challenge: q.Get("code_challenge"),
		ResponseMode: q.Get("response_mode"), Prompt: q.Get("prompt"), Resources: q["resource"]}
	if a.ResponseMode != "form_post" {
		a.ResponseMode = "query"
	}
	if q.Get("response_type") != "code" {
		return a, fail(400, "unsupported_response_type", "response_type must be code.")
	}
	if !c.allows("authorization_code") {
		return a, fail(400, "unauthorized_client", "The client may not use the authorization code flow.")
	}
	if a.Challenge == "" || q.Get("code_challenge_method") != "S256" {
		return a, invalidRequest("code_challenge with code_challenge_method S256 is required.")
	}
	if len(a.Challenge) != 43 {
		return a, invalidRequest("code_challenge is not a SHA-256 challenge.")
	}
	for _, s := range c.allowedScopes(strings.Fields(q.Get("scope"))) {
		if p.knownScope(s) && !slices.Contains(a.Scopes, s) {
			a.Scopes = append(a.Scopes, s)
		}
	}
	if slices.Contains(a.Scopes, "openid") && a.Nonce == "" {
		return a, invalidRequest("nonce is required with the openid scope.")
	}
	if a.Prompt != "" && a.Prompt != "none" && a.Prompt != "login" && a.Prompt != "consent" {
		return a, invalidRequest("prompt must be none, login or consent.")
	}
	if v := q.Get("max_age"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			return a, invalidRequest("max_age is a number of seconds.")
		}
		a.MaxAge = &n
	}
	if err := p.checkResources(a.Resources); err != nil {
		return a, err
	}
	return a, nil
}

// authorize is GET or POST /connect/authorize.
func (p *Provider) authorize(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	_ = r.ParseForm()
	q := r.Form
	ctx := r.Context()
	pushed := false
	if ref, ok := strings.CutPrefix(q.Get("request_uri"), requestURIPrefix); ok {
		var stored url.Values
		found, _ := p.o.Store.Get(ctx, "par:"+hashed(ref), &stored)
		fresh, _ := p.o.Store.SetIfAbsent(ctx, "par-used:"+hashed(ref), true, p.o.Lifetimes.PAR)
		if !found || !fresh || stored.Get("client_id") != q.Get("client_id") {
			p.showError(w, "invalid_request", "request_uri is unknown, expired, used or another client's.")
			return
		}
		q, pushed = stored, true
	} else if q.Get("request_uri") != "" {
		p.showError(w, "invalid_request", "request_uri is not a pushed authorization request.")
		return
	}
	c, redirect, e := p.trustedClient(ctx, q)
	if e != nil {
		p.showError(w, e.Code, e.Description)
		return
	}
	a, e := p.parseAuthorization(c, redirect, q)
	if e == nil && !pushed && (p.o.RequirePAR || c.RequirePAR) {
		e = invalidRequest("A pushed authorization request (request_uri) is required.")
	}
	if e != nil {
		p.respond(w, r, a, map[string]string{"error": e.Code, "error_description": e.Description})
		return
	}
	login := p.session(r)
	if login != nil && (a.Prompt == "login" || (a.MaxAge != nil && p.now().Unix()-login.AuthTime > *a.MaxAge)) {
		login = nil
	}
	ia := &interactionRecord{ID: randomHex(16), Request: a, Login: login}
	p.proceed(w, r, c, ia, false)
}

// missingConsent are the requested scopes the user has not granted the client yet.
func (p *Provider) missingConsent(ctx context.Context, c *Client, subject string, a authRequest) []string {
	if c.FirstParty {
		return nil
	}
	if a.Prompt == "consent" {
		return a.Scopes
	}
	var granted []string
	_, _ = p.o.Store.Get(ctx, "consent:"+subject+" "+c.ID, &granted)
	return slices.DeleteFunc(slices.Clone(a.Scopes), func(s string) bool { return slices.Contains(granted, s) })
}

// proceed takes an authorization (or device approval) as far as it can: to the login page, the consent page, or the
// end. consented says the consent screen was just answered.
func (p *Provider) proceed(w http.ResponseWriter, r *http.Request, c *Client, ia *interactionRecord, consented bool) {
	ctx := r.Context()
	page := ""
	switch {
	case ia.Error != "":
	case ia.Login == nil:
		ia.Prompt, page = "login", p.o.LoginURL
	case !consented && len(p.missingConsent(ctx, c, ia.Login.Subject, ia.Request)) > 0:
		ia.Prompt, page = "consent", p.o.ConsentURL
	}
	if page != "" && ia.Request.Prompt == "none" && ia.Device == "" {
		code := "login_required"
		if ia.Prompt == "consent" {
			code = "consent_required"
		}
		p.respond(w, r, ia.Request, map[string]string{"error": code, "error_description": "The user must interact."})
		return
	}
	if page != "" {
		ia.Browser = hashed(p.browser(w, r))
		if err := p.o.Store.Set(ctx, "interaction:"+ia.ID, ia, p.o.Lifetimes.Interaction); err != nil {
			p.showError(w, "server_error", "The interaction could not be stored.")
			return
		}
		http.Redirect(w, r, page+"?interaction="+ia.ID, http.StatusSeeOther)
		return
	}
	_ = p.o.Store.Delete(ctx, "interaction:"+ia.ID)
	if ia.Device != "" {
		p.finishDevice(w, r, c, ia)
		return
	}
	if ia.Error != "" {
		p.respond(w, r, ia.Request, map[string]string{"error": ia.Error, "error_description": "The user refused."})
		return
	}
	code := random(32)
	record := codeRecord{Request: ia.Request, Login: *ia.Login, Scopes: p.grantedScopes(ctx, c, ia), Family: randomHex(16)}
	if err := p.o.Store.Set(ctx, "code:"+hashed(code), record, p.o.Lifetimes.Code); err != nil {
		p.showError(w, "server_error", "The code could not be stored.")
		return
	}
	p.respond(w, r, ia.Request, map[string]string{"code": code})
}

// grantedScopes are the requested scopes the user granted: all for a first-party client.
func (p *Provider) grantedScopes(ctx context.Context, c *Client, ia *interactionRecord) []string {
	if c.FirstParty {
		return ia.Request.Scopes
	}
	var granted []string
	_, _ = p.o.Store.Get(ctx, "consent:"+ia.Login.Subject+" "+c.ID, &granted)
	if ia.Request.Prompt == "consent" && ia.Granted != nil {
		granted = ia.Granted
	}
	return slices.DeleteFunc(slices.Clone(ia.Request.Scopes), func(s string) bool { return !slices.Contains(granted, s) })
}

// loadInteraction is the browser's interaction, or nil for an unknown, expired or another browser's one.
func (p *Provider) loadInteraction(r *http.Request, id string) *interactionRecord {
	var ia interactionRecord
	c, err := r.Cookie(interactionCookie)
	if err != nil || len(id) != 32 {
		return nil
	}
	if ok, _ := p.o.Store.Get(r.Context(), "interaction:"+id, &ia); !ok || ia.Browser != hashed(c.Value) {
		return nil
	}
	return &ia
}

// resume is where the browser comes back after an interaction.
func (p *Provider) resume(w http.ResponseWriter, r *http.Request) {
	ia := p.loadInteraction(r, r.URL.Query().Get("interaction"))
	if ia == nil {
		p.showError(w, "invalid_request", "The interaction does not exist, expired, or belongs to another browser.")
		return
	}
	c, err := p.findClient(r.Context(), ia.Request.ClientID)
	if err != nil || c == nil {
		p.showError(w, "invalid_client", "The client is unknown.")
		return
	}
	p.proceed(w, r, c, ia, ia.Prompt == "consent")
}

// interaction is the JSON API the application's login and consent pages use.
func (p *Provider) interaction(w http.ResponseWriter, r *http.Request) {
	problems := web.Options{}
	ctx := r.Context()
	w.Header().Set("Cache-Control", "no-store")
	notFound := core.NewNotFound("Tars.IdentityProvider.InteractionNotFound", "The interaction does not exist, expired, or belongs to another browser.")
	id, action := r.PathValue("id"), r.PathValue("action")
	ia := p.loadInteraction(r, id)
	if ia == nil || (r.Method == http.MethodPost && action != "login" && action != "consent" && action != "abort") {
		problems.WriteError(w, r, notFound)
		return
	}
	c, err := p.findClient(ctx, ia.Request.ClientID)
	if err != nil || c == nil {
		problems.WriteError(w, r, notFound)
		return
	}
	next := func() {
		if err := p.o.Store.Set(ctx, "interaction:"+ia.ID, ia, p.o.Lifetimes.Interaction); err != nil {
			problems.WriteError(w, r, err)
			return
		}
		to := p.url("/connect/resume?interaction=" + ia.ID)
		if ia.Error == "" && ia.Prompt == "login" && ia.Login != nil && len(p.missingConsent(ctx, c, ia.Login.Subject, ia.Request)) > 0 {
			ia.Prompt = "consent"
			_ = p.o.Store.Set(ctx, "interaction:"+ia.ID, ia, p.o.Lifetimes.Interaction)
			to = p.o.ConsentURL + "?interaction=" + ia.ID
		}
		p.writeJSON(w, 200, map[string]string{"redirectTo": to}, "no-store")
	}
	switch action {
	case "":
		newScopes := ia.Request.Scopes
		if ia.Login != nil {
			newScopes = p.missingConsent(ctx, c, ia.Login.Subject, ia.Request)
		}
		scopes := []map[string]string{}
		for _, s := range ia.Request.Scopes {
			d, ok := p.catalog[s]
			if !ok {
				d = s
			}
			scopes = append(scopes, map[string]string{"name": s, "description": d})
		}
		resources := ia.Request.Resources
		if resources == nil {
			resources = []string{}
		}
		client := map[string]string{"client_id": c.ID}
		for k, v := range map[string]string{"client_name": c.Name, "client_uri": c.URI, "logo_uri": c.LogoURI} {
			if v != "" {
				client[k] = v
			}
		}
		p.writeJSON(w, 200, map[string]any{"id": ia.ID, "prompt": ia.Prompt, "client": client, "scopes": scopes,
			"newScopes": newScopes, "resources": resources}, "no-store")
	case "abort":
		ia.Error = "access_denied"
		next()
	case "login":
		u, err := p.o.Authenticate(r)
		if err != nil || u == nil {
			problems.WriteError(w, r, core.NewUnauthorized("Tars.IdentityProvider.LoginRequired", "Sign in to the application first."))
			return
		}
		authTime := numeric(u.Claims["auth_time"])
		if authTime == 0 {
			authTime = numeric(u.Claims["iat"])
		}
		if authTime == 0 {
			authTime = p.now().Unix()
		}
		var amr []string
		if list, ok := u.Claims["amr"].([]any); ok {
			for _, v := range list {
				if s, ok := v.(string); ok {
					amr = append(amr, s)
				}
			}
		}
		ia.Login = &Login{Subject: u.ID, AuthTime: authTime, AMR: amr}
		session := random(32)
		if err := p.o.Store.Set(ctx, "session:"+hashed(session), ia.Login, p.o.Lifetimes.Session); err != nil {
			problems.WriteError(w, r, err)
			return
		}
		p.setCookie(w, sessionCookie, session, p.o.Lifetimes.Session)
		next()
	case "consent":
		if ia.Login == nil {
			problems.WriteError(w, r, core.NewUnauthorized("Tars.IdentityProvider.LoginRequired", "Sign in to the application first."))
			return
		}
		var body struct {
			Scopes []string `json:"scopes"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&body)
		for _, s := range body.Scopes {
			if !slices.Contains(ia.Request.Scopes, s) {
				problems.WriteError(w, r, core.NewValidation(nil, "Tars.IdentityProvider.InvalidScopes", "A granted scope was not requested."))
				return
			}
		}
		key := "consent:" + ia.Login.Subject + " " + c.ID
		var granted []string
		_, _ = p.o.Store.Get(ctx, key, &granted)
		for _, s := range body.Scopes {
			if !slices.Contains(granted, s) {
				granted = append(granted, s)
			}
		}
		if err := p.o.Store.Set(ctx, key, granted, 365*24*time.Hour); err != nil {
			problems.WriteError(w, r, err)
			return
		}
		ia.Granted = body.Scopes
		if ia.Granted == nil {
			ia.Granted = []string{}
		}
		ia.Prompt = "consent"
		next()
	}
}

func numeric(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case json.Number:
		i, _ := n.Int64()
		return i
	}
	return 0
}

// par is POST /connect/par (RFC 9126).
func (p *Provider) par(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseForm()
	c, err := p.authenticateClient(r)
	if err != nil {
		p.writeError(w, err)
		return
	}
	q := r.PostForm
	if q.Get("request_uri") != "" {
		p.writeError(w, invalidRequest("request_uri is not allowed in a pushed authorization request."))
		return
	}
	if q.Get("client_id") != "" && q.Get("client_id") != c.ID {
		p.writeError(w, invalidRequest("client_id is not the authenticated client."))
		return
	}
	q.Set("client_id", c.ID)
	for _, k := range []string{"client_secret", "client_assertion", "client_assertion_type"} {
		q.Del(k)
	}
	_, redirect, e := p.trustedClient(r.Context(), q)
	if e == nil {
		_, e = p.parseAuthorization(c, redirect, q)
	}
	if e != nil {
		p.writeError(w, e)
		return
	}
	ref := random(32)
	if err := p.o.Store.Set(r.Context(), "par:"+hashed(ref), q, p.o.Lifetimes.PAR); err != nil {
		p.writeError(w, err)
		return
	}
	p.writeJSON(w, 201, map[string]any{"request_uri": requestURIPrefix + ref, "expires_in": int(p.o.Lifetimes.PAR / time.Second)}, "no-store")
}
