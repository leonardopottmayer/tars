package identityprovider

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"
)

// userinfo is GET or POST /connect/userinfo: the claims of the token's OpenID scopes.
func (p *Provider) userinfo(w http.ResponseWriter, r *http.Request) {
	refuse := func(status int, code, description string) {
		w.Header().Set("WWW-Authenticate", `Bearer error="`+code+`"`)
		p.writeJSON(w, status, map[string]string{"error": code, "error_description": description}, "no-store")
	}
	scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if token == "" || (!strings.EqualFold(scheme, "bearer") && !strings.EqualFold(scheme, "dpop")) {
		refuse(401, "invalid_token", "An access token is required.")
		return
	}
	ctx := r.Context()
	claims, ok := p.verifyAccessToken(ctx, token)
	if !ok {
		refuse(401, "invalid_token", "The access token is not valid.")
		return
	}
	cnf, _ := claims["cnf"].(map[string]any)
	if jkt := text(cnf["jkt"]); jkt != "" {
		proof, err := VerifyDPoP(r.Header.Get("DPoP"), DPoPRequest{Method: r.Method, URL: p.url("/connect/userinfo"), Now: p.now(), AccessToken: token})
		if !strings.EqualFold(scheme, "dpop") || err != nil || proof.JKT != jkt {
			refuse(401, "invalid_dpop_proof", "The DPoP proof does not match the token.")
			return
		}
		if fresh, err := p.o.Store.SetIfAbsent(ctx, "dpop:"+proof.JTI, true, 2*time.Minute); err != nil || !fresh {
			refuse(401, "invalid_dpop_proof", "The DPoP proof was used already.")
			return
		}
	}
	if x5t := text(cnf["x5t#S256"]); x5t != "" {
		if cert := p.certificate(r); cert == nil || CertificateThumbprint(cert) != x5t {
			refuse(401, "invalid_token", "The token is bound to another certificate.")
			return
		}
	}
	scopes := strings.Fields(text(claims["scope"]))
	if !slices.Contains(scopes, "openid") {
		refuse(403, "insufficient_scope", "The access token lacks the openid scope.")
		return
	}
	sub := text(claims["sub"])
	// A revoked consent closes UserInfo at once; a token from token exchange stands on the token it was exchanged for.
	if _, exchanged := claims["act"]; !exchanged {
		if granted, _ := p.o.Store.Get(ctx, grantKey(sub, text(claims["client_id"])), new(bool)); !granted {
			refuse(401, "invalid_token", "The access token was revoked.")
			return
		}
	}
	account, err := p.o.FindAccount(ctx, sub)
	if err != nil {
		p.writeError(w, err)
		return
	}
	if account == nil {
		refuse(401, "invalid_token", "The user no longer exists.")
		return
	}
	body := map[string]any{"sub": sub}
	for _, s := range scopes {
		for _, c := range claimsOf[s] {
			if v, ok := account[c]; ok && v != nil && c != "sub" {
				body[c] = v
			}
		}
	}
	p.writeJSON(w, 200, body, "no-store")
}

// introspect is POST /connect/introspect (RFC 7662), for authenticated confidential clients.
func (p *Provider) introspect(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseForm()
	c, err := p.authenticateClient(r)
	if err == nil && c.public() {
		err = fail(401, "invalid_client", "Introspection is for a confidential client.")
	}
	if err != nil {
		p.writeError(w, err)
		return
	}
	ctx := r.Context()
	token := r.PostForm.Get("token")
	if claims, ok := p.verifyAccessToken(ctx, token); ok {
		out := map[string]any{"active": true, "token_type": "Bearer"}
		for _, k := range []string{"scope", "client_id", "sub", "aud", "iss", "exp", "iat", "jti", "cnf"} {
			if v, ok := claims[k]; ok {
				out[k] = v
			}
		}
		if cnf, _ := claims["cnf"].(map[string]any); cnf["jkt"] != nil {
			out["token_type"] = "DPoP"
		}
		p.writeJSON(w, 200, out, "no-store")
		return
	}
	var rec refreshRecord
	if p.liveRefresh(ctx, token, &rec) && rec.ClientID == c.ID {
		p.writeJSON(w, 200, map[string]any{"active": true, "token_type": "refresh_token", "scope": strings.Join(rec.Scopes, " "),
			"client_id": rec.ClientID, "sub": rec.Login.Subject, "iss": p.o.Issuer, "iat": rec.IssuedAt}, "no-store")
		return
	}
	p.writeJSON(w, 200, map[string]any{"active": false}, "no-store")
}

// liveRefresh reads a refresh token that is unused and not revoked.
func (p *Provider) liveRefresh(ctx context.Context, token string, rec *refreshRecord) bool {
	h := hashed(token)
	if found, _ := p.o.Store.Get(ctx, "refresh:"+h, rec); !found || p.familyRevoked(ctx, rec.Family) {
		return false
	}
	used, _ := p.o.Store.Get(ctx, "refresh-used:"+h, new(bool))
	return !used
}

// revoke is POST /connect/revoke (RFC 7009): 200 even for an unknown token.
func (p *Provider) revoke(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseForm()
	c, err := p.authenticateClient(r)
	if err != nil {
		p.writeError(w, err)
		return
	}
	ctx := r.Context()
	token := r.PostForm.Get("token")
	var rec refreshRecord
	if found, _ := p.o.Store.Get(ctx, "refresh:"+hashed(token), &rec); found && rec.ClientID == c.ID {
		p.revokeFamily(ctx, rec.Family)
	} else if claims, ok := p.verifyAccessToken(ctx, token); ok && text(claims["client_id"]) == c.ID && p.o.Revocations != nil {
		exp, _ := claims["exp"].(float64)
		if err := p.o.Revocations.RevokeJTI(ctx, text(claims["jti"]), time.Unix(int64(exp), 0)); err != nil {
			p.writeError(w, err)
			return
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
}

// RevokeConsent forgets the scopes the user granted the client and revokes its refresh tokens for the user (and
// UserInfo with its access tokens).
func (p *Provider) RevokeConsent(ctx context.Context, subject, clientID string) error {
	if err := p.o.Store.Delete(ctx, "consent:"+subject+" "+clientID); err != nil {
		return err
	}
	return p.o.Store.Delete(ctx, grantKey(subject, clientID))
}

// TakeCode reads and consumes a code issued to clientID without a token request: for a sign-in that ends at the
// provider itself, such as the SAML identity provider's.
func (p *Provider) TakeCode(ctx context.Context, code, clientID string) (*Login, bool) {
	var rec codeRecord
	if found, _ := p.o.Store.Get(ctx, "code:"+hashed(code), &rec); !found || rec.Request.ClientID != clientID {
		return nil, false
	}
	if fresh, _ := p.o.Store.SetIfAbsent(ctx, "code-used:"+hashed(code), true, p.o.Lifetimes.Code); !fresh {
		return nil, false
	}
	return &rec.Login, true
}
