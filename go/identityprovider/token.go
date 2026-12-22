package identityprovider

import (
	"context"
	"crypto/sha256"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

type refreshRecord struct {
	ClientID    string   `json:"client_id"`
	Login       Login    `json:"login"`
	Scopes      []string `json:"scopes"`
	Resources   []string `json:"resources,omitempty"`
	Family      string   `json:"family"`
	FamilyStart int64    `json:"family_start"`
	IssuedAt    int64    `json:"iat"`
	JKT         string   `json:"jkt,omitempty"`
}

type deviceRecord struct {
	ClientID  string   `json:"client_id"`
	Scopes    []string `json:"scopes"`
	Resources []string `json:"resources,omitempty"`
	UserCode  string   `json:"user_code"`
	Status    string   `json:"status"` // pending, approved, denied
	Login     *Login   `json:"login,omitempty"`
	Granted   []string `json:"granted,omitempty"`
	Interval  int64    `json:"interval"`
	LastPoll  int64    `json:"last_poll"`
	ExpiresAt int64    `json:"expires_at"`
}

// binding is what a token request binds its tokens to: a DPoP key, a client certificate.
type binding struct {
	jkt, x5t string
}

func (b binding) cnf() map[string]any {
	cnf := map[string]any{}
	if b.jkt != "" {
		cnf["jkt"] = b.jkt
	}
	if b.x5t != "" {
		cnf["x5t#S256"] = b.x5t
	}
	return cnf
}

// bindingOf checks the request's DPoP proof and reads its certificate.
func (p *Provider) bindingOf(r *http.Request, c *Client) (binding, error) {
	var b binding
	if proof := r.Header.Get("DPoP"); proof != "" {
		pr, err := VerifyDPoP(proof, DPoPRequest{Method: r.Method, URL: p.url(r.URL.Path), Now: p.now()})
		if err != nil {
			return b, fail(400, "invalid_dpop_proof", "The DPoP proof is not valid.")
		}
		if fresh, err := p.o.Store.SetIfAbsent(r.Context(), "dpop:"+pr.JTI, true, 2*time.Minute); err != nil || !fresh {
			return b, fail(400, "invalid_dpop_proof", "The DPoP proof was used already.")
		}
		b.jkt = pr.JKT
	} else if c.DPoPBoundAccessTokens {
		return b, invalidRequest("The client's tokens are DPoP-bound: send a DPoP proof.")
	}
	if cert := p.certificate(r); cert != nil {
		b.x5t = CertificateThumbprint(cert)
	}
	return b, nil
}

// audienceOf is aud for the resources: the default audience without any.
func (p *Provider) audienceOf(resources []string) any {
	switch len(resources) {
	case 0:
		return p.o.DefaultAudience
	case 1:
		return resources[0]
	}
	return resources
}

// tokenScopes keep the granted scopes the resources take, plus the OpenID scopes that open UserInfo.
func (p *Provider) tokenScopes(granted, resources []string) []string {
	allowed := []string{"openid", "profile", "email"}
	if len(resources) == 0 {
		allowed = append(allowed, p.resources[""]...)
	}
	for _, r := range resources {
		allowed = append(allowed, p.resources[r]...)
	}
	return slices.DeleteFunc(slices.Clone(granted), func(s string) bool { return !slices.Contains(allowed, s) })
}

type issued struct {
	body map[string]any
	jti  string
}

// issue signs an access token (and an ID token with openid and a nonce or login), the token response's body.
func (p *Provider) issue(c *Client, subject string, scopes, resources []string, login *Login, b binding, extra map[string]any, nonce string) (*issued, error) {
	now := p.now().Unix()
	jti := randomHex(16)
	exp := now + int64(p.o.Lifetimes.AccessToken/time.Second)
	claims := map[string]any{"iss": p.o.Issuer, "sub": subject, "aud": p.audienceOf(resources), "client_id": c.ID,
		"iat": now, "nbf": now, "exp": exp, "jti": jti}
	ts := p.tokenScopes(scopes, resources)
	if len(ts) > 0 {
		claims["scope"] = strings.Join(ts, " ")
	}
	if login != nil {
		claims["auth_time"] = login.AuthTime
		if len(login.AMR) > 0 {
			claims["amr"] = login.AMR
		}
	}
	if cnf := b.cnf(); len(cnf) > 0 {
		claims["cnf"] = cnf
	}
	for k, v := range extra {
		claims[k] = v
	}
	at, err := p.o.Tokens.Sign(claims, "at+jwt")
	if err != nil {
		return nil, err
	}
	tokenType := "Bearer"
	if b.jkt != "" {
		tokenType = "DPoP"
	}
	body := map[string]any{"access_token": at, "token_type": tokenType, "expires_in": int64(p.o.Lifetimes.AccessToken / time.Second)}
	if len(ts) > 0 {
		body["scope"] = strings.Join(ts, " ")
	}
	if login != nil && slices.Contains(scopes, "openid") {
		h := sha256.Sum256([]byte(at))
		id := map[string]any{"iss": p.o.Issuer, "sub": subject, "aud": c.ID, "iat": now,
			"exp": now + int64(p.o.Lifetimes.IDToken/time.Second), "auth_time": login.AuthTime, "at_hash": b64.EncodeToString(h[:16])}
		if nonce != "" {
			id["nonce"] = nonce
		}
		if len(login.AMR) > 0 {
			id["amr"] = login.AMR
		}
		if body["id_token"], err = p.o.Tokens.Sign(id, "JWT"); err != nil {
			return nil, err
		}
	}
	return &issued{body, jti}, nil
}

// withRefresh adds a refresh token to a response: for a client that may refresh, and in an OpenID Connect request
// only with offline_access.
func (p *Provider) withRefresh(ctx context.Context, c *Client, res *issued, r refreshRecord) error {
	if !c.allows("refresh_token") || (slices.Contains(r.Scopes, "openid") && !slices.Contains(r.Scopes, "offline_access")) {
		return nil
	}
	now := p.now().Unix()
	if r.FamilyStart == 0 {
		r.FamilyStart = now
	}
	r.IssuedAt = now
	ttl := min(p.o.Lifetimes.RefreshIdle, time.Duration(r.FamilyStart-now)*time.Second+p.o.Lifetimes.RefreshToken)
	if ttl <= 0 {
		return nil
	}
	if !c.public() {
		r.JKT = "" // a confidential client's refresh token is bound by its authentication
	}
	token := random(32)
	if err := p.o.Store.Set(ctx, "refresh:"+hashed(token), r, ttl); err != nil {
		return err
	}
	res.body["refresh_token"] = token
	return nil
}

// familyRevoked says whether a code or refresh token family was revoked (a code or refresh token used twice).
func (p *Provider) familyRevoked(ctx context.Context, family string) bool {
	revoked, _ := p.o.Store.Get(ctx, "family-revoked:"+family, new(bool))
	return revoked
}

func (p *Provider) revokeFamily(ctx context.Context, family string) {
	_ = p.o.Store.Set(ctx, "family-revoked:"+family, true, p.o.Lifetimes.RefreshToken)
	if p.o.Revocations == nil {
		return
	}
	var jtis []string
	_, _ = p.o.Store.Get(ctx, "family-jtis:"+family, &jtis)
	for _, j := range jtis {
		_ = p.o.Revocations.RevokeJTI(ctx, j, p.now().Add(p.o.Lifetimes.AccessToken))
	}
}

// remember keeps the access tokens a family issued, so a reused code revokes them.
func (p *Provider) remember(ctx context.Context, family, jti string) {
	var jtis []string
	_, _ = p.o.Store.Get(ctx, "family-jtis:"+family, &jtis)
	_ = p.o.Store.Set(ctx, "family-jtis:"+family, append(jtis, jti), p.o.Lifetimes.AccessToken)
}

func grantKey(subject, clientID string) string { return "grant:" + subject + " " + clientID }

// narrow is the requested subset of what was authorized; asking for more is an error.
func narrow(requested, authorized []string, code string) ([]string, *oauthError) {
	if len(requested) == 0 {
		return authorized, nil
	}
	for _, s := range requested {
		if !slices.Contains(authorized, s) {
			return nil, fail(400, code, "%s was not authorized.", s)
		}
	}
	return requested, nil
}

// token is POST /connect/token.
func (p *Provider) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		p.writeError(w, invalidRequest("The body is not a form."))
		return
	}
	c, err := p.authenticateClient(r)
	if err != nil {
		p.writeError(w, err)
		return
	}
	grant := r.PostForm.Get("grant_type")
	if !c.allows(grant) {
		p.writeError(w, fail(400, "unauthorized_client", "The client may not use the %s grant.", grant))
		return
	}
	b, err := p.bindingOf(r, c)
	if err != nil {
		p.writeError(w, err)
		return
	}
	var res *issued
	switch grant {
	case "authorization_code":
		res, err = p.codeGrant(r, c, b)
	case "refresh_token":
		res, err = p.refreshGrant(r, c, b)
	case "client_credentials":
		res, err = p.clientCredentials(r, c, b)
	case DeviceCodeGrant:
		res, err = p.deviceGrant(r, c, b)
	case TokenExchange:
		res, err = p.exchange(r, c, b)
	default:
		err = fail(400, "unsupported_grant_type", "grant_type %q is not supported.", grant)
	}
	if err != nil {
		p.writeError(w, err)
		return
	}
	p.writeJSON(w, 200, res.body, "no-store")
}

func (p *Provider) codeGrant(r *http.Request, c *Client, b binding) (*issued, error) {
	ctx := r.Context()
	code := r.PostForm.Get("code")
	var rec codeRecord
	found, err := p.o.Store.Get(ctx, "code:"+hashed(code), &rec)
	if err != nil {
		return nil, err
	}
	if !found || rec.Request.ClientID != c.ID {
		return nil, invalidGrant("The code is unknown, expired or another client's.")
	}
	if fresh, err := p.o.Store.SetIfAbsent(ctx, "code-used:"+hashed(code), true, p.o.Lifetimes.Code); err != nil || !fresh {
		p.revokeFamily(ctx, rec.Family)
		return nil, invalidGrant("The code was used already; the tokens it issued are revoked.")
	}
	if r.PostForm.Get("redirect_uri") != rec.Request.RedirectURI {
		return nil, invalidGrant("redirect_uri does not match the authorization request.")
	}
	if !VerifyPKCE(r.PostForm.Get("code_verifier"), rec.Request.Challenge) {
		return nil, invalidGrant("code_verifier does not match the code_challenge.")
	}
	resources, e := narrow(r.PostForm["resource"], rec.Request.Resources, "invalid_target")
	if e != nil {
		return nil, e
	}
	res, err := p.issue(c, rec.Login.Subject, rec.Scopes, resources, &rec.Login, b, nil, rec.Request.Nonce)
	if err != nil {
		return nil, err
	}
	p.remember(ctx, rec.Family, res.jti)
	if err := p.o.Store.Set(ctx, grantKey(rec.Login.Subject, c.ID), true, 365*24*time.Hour); err != nil {
		return nil, err
	}
	return res, p.withRefresh(ctx, c, res, refreshRecord{ClientID: c.ID, Login: rec.Login, Scopes: rec.Scopes, Resources: rec.Request.Resources, Family: rec.Family, JKT: b.jkt})
}

func (p *Provider) refreshGrant(r *http.Request, c *Client, b binding) (*issued, error) {
	ctx := r.Context()
	token := r.PostForm.Get("refresh_token")
	var rec refreshRecord
	found, err := p.o.Store.Get(ctx, "refresh:"+hashed(token), &rec)
	if err != nil {
		return nil, err
	}
	if !found || rec.ClientID != c.ID || p.familyRevoked(ctx, rec.Family) {
		return nil, invalidGrant("The refresh token is unknown, expired, revoked or another client's.")
	}
	if fresh, err := p.o.Store.SetIfAbsent(ctx, "refresh-used:"+hashed(token), true, p.o.Lifetimes.RefreshToken); err != nil || !fresh {
		p.revokeFamily(ctx, rec.Family)
		return nil, invalidGrant("The refresh token was used already; its family is revoked.")
	}
	if granted, _ := p.o.Store.Get(ctx, grantKey(rec.Login.Subject, c.ID), new(bool)); !granted {
		return nil, invalidGrant("The user's grant to the client was revoked.")
	}
	if rec.JKT != "" && b.jkt != rec.JKT {
		return nil, invalidGrant("The refresh token is bound to another DPoP key.")
	}
	scopes, e := narrow(strings.Fields(r.PostForm.Get("scope")), rec.Scopes, "invalid_scope")
	if e != nil {
		return nil, e
	}
	resources, e := narrow(r.PostForm["resource"], rec.Resources, "invalid_target")
	if e != nil {
		return nil, e
	}
	res, err := p.issue(c, rec.Login.Subject, scopes, resources, &rec.Login, b, nil, "")
	if err != nil {
		return nil, err
	}
	p.remember(ctx, rec.Family, res.jti)
	next := rec // the refresh token keeps the authorization's scopes; only this access token is narrowed
	if next.JKT == "" {
		next.JKT = b.jkt
	}
	return res, p.withRefresh(ctx, c, res, next)
}

func (p *Provider) clientCredentials(r *http.Request, c *Client, b binding) (*issued, error) {
	if c.public() {
		return nil, fail(400, "unauthorized_client", "client_credentials is for a confidential client.")
	}
	resources := r.PostForm["resource"]
	if err := p.checkResources(resources); err != nil {
		return nil, err
	}
	scopes := []string{}
	for _, s := range c.allowedScopes(strings.Fields(r.PostForm.Get("scope"))) {
		if p.knownScope(s) && !slices.Contains(oidcScopes, s) {
			scopes = append(scopes, s)
		}
	}
	return p.issue(c, c.ID, scopes, resources, nil, b, nil, "")
}

// verifyAccessToken reads an access token this provider issued and that is still valid.
func (p *Provider) verifyAccessToken(ctx context.Context, token string) (map[string]any, bool) {
	t, err := jwt.ParseSigned(token, []jose.SignatureAlgorithm{jose.ES256})
	if err != nil || len(t.Headers) != 1 || t.Headers[0].ExtraHeaders["typ"] != "at+jwt" {
		return nil, false
	}
	keys := p.o.Tokens.JWKS()
	var claims map[string]any
	var std jwt.Claims
	for _, k := range keys.Key(t.Headers[0].KeyID) {
		if t.Claims(k.Public(), &claims, &std) == nil {
			if std.Issuer != p.o.Issuer || std.ValidateWithLeeway(jwt.Expected{Time: p.now()}, 0) != nil {
				return nil, false
			}
			if p.o.Revocations != nil {
				if revoked, err := p.o.Revocations.IsJTIRevoked(ctx, std.ID); err != nil || revoked {
					return nil, false
				}
			}
			return claims, true
		}
	}
	return nil, false
}

func (p *Provider) exchange(r *http.Request, c *Client, b binding) (*issued, error) {
	if c.public() {
		return nil, fail(400, "unauthorized_client", "Token exchange is for a confidential client.")
	}
	ctx, f := r.Context(), r.PostForm
	if f.Get("subject_token_type") != AccessTokenType {
		return nil, invalidRequest("subject_token_type must be %s.", AccessTokenType)
	}
	subject, ok := p.verifyAccessToken(ctx, f.Get("subject_token"))
	if !ok {
		return nil, invalidGrant("subject_token is not a valid access token of this provider.")
	}
	act := map[string]any{"client_id": c.ID}
	if f.Get("actor_token") != "" {
		actor, ok := p.verifyAccessToken(ctx, f.Get("actor_token"))
		if !ok {
			return nil, invalidGrant("actor_token is not a valid access token of this provider.")
		}
		act["sub"] = actor["sub"]
	}
	if prior, ok := subject["act"]; ok {
		act["act"] = prior
	}
	resources := f["resource"]
	if len(resources) == 0 && f.Get("audience") != "" {
		resources = []string{f.Get("audience")}
	}
	if err := p.checkResources(resources); err != nil {
		return nil, err
	}
	held := strings.Fields(text(subject["scope"]))
	asked := strings.Fields(f.Get("scope"))
	if len(asked) == 0 {
		asked = held
	}
	scopes := slices.DeleteFunc(asked, func(s string) bool { return !slices.Contains(held, s) })
	extra := map[string]any{"act": act}
	for _, k := range []string{"auth_time", "amr"} {
		if v, ok := subject[k]; ok {
			extra[k] = v
		}
	}
	res, err := p.issue(c, text(subject["sub"]), scopes, resources, nil, b, extra, "")
	if err != nil {
		return nil, err
	}
	res.body["issued_token_type"] = AccessTokenType
	return res, nil
}

func text(v any) string {
	s, _ := v.(string)
	return s
}

// device is POST /connect/device (RFC 8628).
func (p *Provider) device(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseForm()
	c, err := p.authenticateClient(r)
	if err != nil {
		p.writeError(w, err)
		return
	}
	if !c.allows(DeviceCodeGrant) {
		p.writeError(w, fail(400, "unauthorized_client", "The client may not use the device flow."))
		return
	}
	resources := r.PostForm["resource"]
	if e := p.checkResources(resources); e != nil {
		p.writeError(w, e)
		return
	}
	scopes := []string{}
	for _, s := range c.allowedScopes(strings.Fields(r.PostForm.Get("scope"))) {
		if p.knownScope(s) && !slices.Contains(scopes, s) {
			scopes = append(scopes, s)
		}
	}
	deviceCode, userCode := random(32), NewDeviceUserCode()
	life := p.o.Lifetimes.DeviceCode
	rec := deviceRecord{ClientID: c.ID, Scopes: scopes, Resources: resources, UserCode: userCode, Status: "pending", Interval: 5, ExpiresAt: p.now().Add(life).Unix()}
	ctx := r.Context()
	if err := p.o.Store.Set(ctx, "device:"+hashed(deviceCode), rec, life); err == nil {
		err = p.o.Store.Set(ctx, "user-code:"+userCode, hashed(deviceCode), life)
	}
	if err != nil {
		p.writeError(w, err)
		return
	}
	verify := p.url("/connect/verify")
	p.writeJSON(w, 200, map[string]any{"device_code": deviceCode, "user_code": DisplayDeviceUserCode(userCode), "verification_uri": verify,
		"verification_uri_complete": verify + "?user_code=" + DisplayDeviceUserCode(userCode), "expires_in": int64(life / time.Second), "interval": 5}, "no-store")
}

func (p *Provider) deviceGrant(r *http.Request, c *Client, b binding) (*issued, error) {
	ctx := r.Context()
	key := "device:" + hashed(r.PostForm.Get("device_code"))
	var rec deviceRecord
	found, err := p.o.Store.Get(ctx, key, &rec)
	if err != nil {
		return nil, err
	}
	now := p.now().Unix()
	if !found || rec.ClientID != c.ID || now >= rec.ExpiresAt {
		return nil, fail(400, "expired_token", "The device code is unknown or expired.")
	}
	ttl := time.Duration(rec.ExpiresAt-now) * time.Second
	switch rec.Status {
	case "denied":
		_ = p.o.Store.Delete(ctx, key)
		return nil, fail(400, "access_denied", "The user refused.")
	case "pending":
		slow := rec.LastPoll != 0 && now-rec.LastPoll < rec.Interval
		if slow {
			rec.Interval += 5
		}
		rec.LastPoll = now
		_ = p.o.Store.Set(ctx, key, rec, ttl)
		if slow {
			return nil, fail(400, "slow_down", "Poll less often.")
		}
		return nil, fail(400, "authorization_pending", "The user has not answered yet.")
	}
	if fresh, err := p.o.Store.SetIfAbsent(ctx, key+":used", true, ttl); err != nil || !fresh {
		return nil, invalidGrant("The device code was used already.")
	}
	_ = p.o.Store.Delete(ctx, key)
	res, err := p.issue(c, rec.Login.Subject, rec.Granted, rec.Resources, rec.Login, b, nil, "")
	if err != nil {
		return nil, err
	}
	if err := p.o.Store.Set(ctx, grantKey(rec.Login.Subject, c.ID), true, 365*24*time.Hour); err != nil {
		return nil, err
	}
	family := randomHex(16)
	p.remember(ctx, family, res.jti)
	return res, p.withRefresh(ctx, c, res, refreshRecord{ClientID: c.ID, Login: *rec.Login, Scopes: rec.Granted, Resources: rec.Resources, Family: family, JKT: b.jkt})
}

// verify is GET /connect/verify: the browser side of the device flow.
func (p *Provider) verify(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	input := r.URL.Query().Get("user_code")
	if input == "" {
		http.Redirect(w, r, p.o.DeviceURL, http.StatusSeeOther)
		return
	}
	code := NormalizeDeviceUserCode(input)
	var deviceKey string
	var rec deviceRecord
	found, _ := p.o.Store.Get(ctx, "user-code:"+code, &deviceKey)
	if found {
		found, _ = p.o.Store.Get(ctx, "device:"+deviceKey, &rec)
	}
	if !found || rec.Status != "pending" {
		http.Redirect(w, r, p.o.DeviceURL+"?error=invalid_user_code", http.StatusSeeOther)
		return
	}
	_ = p.o.Store.Delete(ctx, "user-code:"+code)
	c, err := p.findClient(ctx, rec.ClientID)
	if err != nil || c == nil {
		http.Redirect(w, r, p.o.DeviceURL+"?error=invalid_user_code", http.StatusSeeOther)
		return
	}
	ia := &interactionRecord{ID: randomHex(16), Device: deviceKey, Login: p.session(r),
		Request: authRequest{ClientID: c.ID, Scopes: rec.Scopes, Resources: rec.Resources}}
	p.proceed(w, r, c, ia, false)
}

// finishDevice records the user's answer and sends the browser to the device page.
func (p *Provider) finishDevice(w http.ResponseWriter, r *http.Request, c *Client, ia *interactionRecord) {
	ctx := r.Context()
	key := "device:" + ia.Device
	var rec deviceRecord
	if found, _ := p.o.Store.Get(ctx, key, &rec); !found {
		http.Redirect(w, r, p.o.DeviceURL+"?error=expired_token", http.StatusSeeOther)
		return
	}
	ttl := time.Until(time.Unix(rec.ExpiresAt, 0))
	if ia.Error != "" {
		rec.Status = "denied"
		_ = p.o.Store.Set(ctx, key, rec, ttl)
		http.Redirect(w, r, p.o.DeviceURL+"?error="+ia.Error, http.StatusSeeOther)
		return
	}
	rec.Status, rec.Login, rec.Granted = "approved", ia.Login, p.grantedScopes(ctx, c, ia)
	_ = p.o.Store.Set(ctx, key, rec, ttl)
	http.Redirect(w, r, p.o.DeviceURL+"?result=approved", http.StatusSeeOther)
}
