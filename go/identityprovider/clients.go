package identityprovider

import (
	"context"
	"crypto"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// Client is an OAuth client, in RFC 7591's member names.
type Client struct {
	ID string `json:"client_id"`
	// Secret, for a configured client: kept as its hash (HashClientSecret), never in the clear.
	Secret                  string              `json:"client_secret,omitempty"`
	Name                    string              `json:"client_name,omitempty"`
	URI                     string              `json:"client_uri,omitempty"`
	LogoURI                 string              `json:"logo_uri,omitempty"`
	RedirectURIs            []string            `json:"redirect_uris,omitempty"`
	GrantTypes              []string            `json:"grant_types,omitempty"`
	ResponseTypes           []string            `json:"response_types,omitempty"`
	Scope                   string              `json:"scope,omitempty"` // the scopes it may use; empty: any
	TokenEndpointAuthMethod string              `json:"token_endpoint_auth_method,omitempty"`
	JWKS                    *jose.JSONWebKeySet `json:"jwks,omitempty"`
	JWKSURI                 string              `json:"jwks_uri,omitempty"`
	TLSClientAuthSubjectDN  string              `json:"tls_client_auth_subject_dn,omitempty"`
	DPoPBoundAccessTokens   bool                `json:"dpop_bound_access_tokens,omitempty"`
	RequirePAR              bool                `json:"require_pushed_authorization_requests,omitempty"`
	// FirstParty skips the consent screen. Only a configured client can be first-party.
	FirstParty bool `json:"-"`
}

// HashClientSecret is how a client secret is stored: the same as Tars for .NET and Node, so all read one client table.
func HashClientSecret(secret string) string {
	h := sha256.Sum256([]byte(secret))
	return "sha256:" + hex.EncodeToString(h[:])
}

// VerifyClientSecret says whether secret is the one hash was made from, in constant time.
func VerifyClientSecret(secret, hash string) bool {
	return subtle.ConstantTimeCompare([]byte(HashClientSecret(secret)), []byte(hash)) == 1
}

var authMethods = []string{"client_secret_basic", "client_secret_post", "private_key_jwt", "tls_client_auth", "self_signed_tls_client_auth", "none"}

func (c *Client) prepare(configured bool) error {
	if c.ID == "" {
		return errors.New("identityprovider: a client needs a client_id")
	}
	if c.GrantTypes == nil {
		c.GrantTypes = []string{"authorization_code", "refresh_token"}
	}
	if c.TokenEndpointAuthMethod == "" {
		c.TokenEndpointAuthMethod = "none"
		if c.Secret != "" {
			c.TokenEndpointAuthMethod = "client_secret_basic"
		}
	}
	if !slices.Contains(authMethods, c.TokenEndpointAuthMethod) {
		return fmt.Errorf("identityprovider: client %q: token_endpoint_auth_method %q is not supported", c.ID, c.TokenEndpointAuthMethod)
	}
	if c.Secret != "" && !strings.HasPrefix(c.Secret, "sha256:") {
		c.Secret = HashClientSecret(c.Secret)
	}
	if c.usesSecret() && c.Secret == "" && configured {
		return fmt.Errorf("identityprovider: client %q uses %s but has no secret", c.ID, c.TokenEndpointAuthMethod)
	}
	for _, u := range c.RedirectURIs {
		if !IsRegistrableRedirectURI(u) {
			return fmt.Errorf("identityprovider: client %q: redirect URI %q is not https, loopback http or a private-use scheme", c.ID, u)
		}
	}
	return nil
}

func (c *Client) usesSecret() bool {
	return c.TokenEndpointAuthMethod == "client_secret_basic" || c.TokenEndpointAuthMethod == "client_secret_post"
}

func (c *Client) public() bool { return c.TokenEndpointAuthMethod == "none" }

func (c *Client) allows(grant string) bool { return slices.Contains(c.GrantTypes, grant) }

// allowedScopes keeps the requested scopes the client may use; the rest are dropped, not an error.
func (c *Client) allowedScopes(requested []string) []string {
	if c.Scope == "" {
		return requested
	}
	mine := strings.Fields(c.Scope)
	return slices.DeleteFunc(slices.Clone(requested), func(s string) bool { return !slices.Contains(mine, s) && !slices.Contains(oidcScopes, s) })
}

// findClient is a configured, registered, or metadata document client; nil for an unknown one.
func (p *Provider) findClient(ctx context.Context, id string) (*Client, error) {
	if c := p.clients[id]; c != nil {
		return c, nil
	}
	if IsMetadataDocumentClientID(id) {
		return p.metadataDocument(ctx, id)
	}
	var c Client
	ok, err := p.o.Store.Get(ctx, "client:"+id, &c)
	if !ok || err != nil {
		return nil, err
	}
	return &c, nil
}

// nonPublic are the address ranges a metadata document may not live on: no server-side request forgery.
var nonPublic = func() []netip.Prefix {
	out := []netip.Prefix{}
	for _, s := range []string{"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/3", "::/127", "fc00::/7", "fe80::/10", "ff00::/8"} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

// IsPublicHost says whether every address the host resolves to is public.
func IsPublicHost(ctx context.Context, host string) bool {
	host = strings.Trim(host, "[]")
	var addrs []netip.Addr
	if a, err := netip.ParseAddr(host); err == nil {
		addrs = []netip.Addr{a}
	} else {
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil {
			return false
		}
		addrs = ips
	}
	if len(addrs) == 0 {
		return false
	}
	for _, a := range addrs {
		a = a.Unmap()
		for _, n := range nonPublic {
			if n.Contains(a) {
				return false
			}
		}
	}
	return true
}

// fetchJSON gets a small JSON document: no redirects, the client's timeout, at most limit bytes.
func (p *Provider) fetchJSON(ctx context.Context, raw string, limit int64, v any) (time.Duration, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return 0, err
	}
	if !p.o.AllowPrivateMetadataHosts && !IsPublicHost(ctx, u.Hostname()) {
		return 0, errors.New("the host is not public")
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	req.Header.Set("Accept", "application/json")
	res, err := p.o.HTTPClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return 0, fmt.Errorf("status %d", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || int64(len(body)) > limit {
		return 0, errors.New("the document is too large")
	}
	maxAge := time.Duration(0)
	for _, d := range strings.Split(res.Header.Get("Cache-Control"), ",") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(d), "max-age="); ok {
			if n, err := strconv.Atoi(v); err == nil {
				maxAge = time.Duration(n) * time.Second
			}
		}
	}
	return maxAge, json.Unmarshal(body, v)
}

// metadataDocument is the client a Client ID Metadata Document describes, cached as its headers say (5 minutes to
// 24 hours).
func (p *Provider) metadataDocument(ctx context.Context, id string) (*Client, error) {
	var c Client
	if ok, err := p.o.Store.Get(ctx, "cimd:"+id, &c); ok || err != nil {
		return &c, err
	}
	if !IsValidClientIDMetadataURL(id) {
		return nil, nil
	}
	maxAge, err := p.fetchJSON(ctx, id, 5*1024, &c)
	if err != nil || c.ID != id || len(c.RedirectURIs) == 0 || c.Secret != "" ||
		(c.TokenEndpointAuthMethod != "none" && c.TokenEndpointAuthMethod != "private_key_jwt") ||
		(c.TokenEndpointAuthMethod == "private_key_jwt" && c.JWKS == nil && c.JWKSURI == "") {
		return nil, nil
	}
	c.Scope, c.FirstParty, c.GrantTypes = "", false, []string{"authorization_code", "refresh_token"}
	if c.prepare(false) != nil {
		return nil, nil
	}
	ttl := min(max(maxAge, 5*time.Minute), 24*time.Hour)
	return &c, p.o.Store.Set(ctx, "cimd:"+id, c, ttl)
}

// certificate is the client certificate of the connection, or of Client-Cert when trusted.
func (p *Provider) certificate(r *http.Request) *x509.Certificate {
	if p.o.TrustClientCertHeader {
		return CertificateFromHeader(r.Header.Get(ClientCertHeader))
	}
	if r.TLS != nil && len(r.TLS.PeerCertificates) > 0 {
		return r.TLS.PeerCertificates[0]
	}
	return nil
}

func (p *Provider) keysOf(ctx context.Context, c *Client) (*jose.JSONWebKeySet, error) {
	if c.JWKS != nil {
		return c.JWKS, nil
	}
	var set jose.JSONWebKeySet
	if c.JWKSURI == "" {
		return &set, nil
	}
	_, err := p.fetchJSON(ctx, c.JWKSURI, 64*1024, &set)
	return &set, err
}

// authenticateClient reads and checks the client of a token-endpoint-style request; the method must be the client's.
func (p *Provider) authenticateClient(r *http.Request) (*Client, error) {
	ctx := r.Context()
	id, secret, basic := r.BasicAuth()
	if basic {
		id, _ = url.QueryUnescape(id)
		secret, _ = url.QueryUnescape(secret)
	}
	method := "none"
	switch {
	case basic:
		method = "client_secret_basic"
	case r.PostForm.Get("client_assertion") != "":
		method = "private_key_jwt"
	case r.PostForm.Get("client_secret") != "":
		method, secret = "client_secret_post", r.PostForm.Get("client_secret")
	}
	if id == "" {
		id = r.PostForm.Get("client_id")
	}
	var assertion *jwt.JSONWebToken
	if method == "private_key_jwt" {
		if r.PostForm.Get("client_assertion_type") != assertionType {
			return nil, invalidRequest("client_assertion_type must be %s.", assertionType)
		}
		a, err := jwt.ParseSigned(r.PostForm.Get("client_assertion"), []jose.SignatureAlgorithm{jose.ES256})
		if err != nil {
			return nil, fail(401, "invalid_client", "The client assertion is not an ES256 JWT.")
		}
		var claims jwt.Claims
		_ = a.UnsafeClaimsWithoutVerification(&claims)
		if id == "" {
			id = claims.Issuer
		}
		assertion = a
	}
	refused := &oauthError{Status: 401, Code: "invalid_client", Description: "Client authentication failed.", basic: basic}
	if id == "" {
		return nil, refused
	}
	c, err := p.findClient(ctx, id)
	if err != nil {
		return nil, err
	}
	if c == nil {
		return nil, refused
	}
	if method == "none" {
		switch c.TokenEndpointAuthMethod {
		case "tls_client_auth":
			cert := p.certificate(r)
			if cert == nil || c.TLSClientAuthSubjectDN == "" || !SubjectMatches(cert, c.TLSClientAuthSubjectDN) {
				return nil, refused
			}
			return c, nil
		case "self_signed_tls_client_auth":
			cert := p.certificate(r)
			keys, err := p.keysOf(ctx, c)
			if cert == nil || err != nil || !holdsKey(keys, cert) {
				return nil, refused
			}
			return c, nil
		}
	}
	if method != c.TokenEndpointAuthMethod {
		return nil, refused
	}
	switch method {
	case "client_secret_basic", "client_secret_post":
		if !VerifyClientSecret(secret, c.Secret) {
			return nil, refused
		}
	case "private_key_jwt":
		keys, err := p.keysOf(ctx, c)
		if err != nil {
			return nil, refused
		}
		var claims jwt.Claims
		verified := false
		for _, k := range keys.Keys {
			if assertion.Claims(k.Public(), &claims) == nil {
				verified = true
				break
			}
		}
		audience := slices.ContainsFunc(claims.Audience, func(a string) bool {
			return a == p.o.Issuer || a == p.o.Issuer+"/" || a == p.url(r.URL.Path)
		})
		if !verified || claims.Issuer != id || claims.Subject != id || !audience || claims.ID == "" ||
			claims.Validate(jwt.Expected{Time: p.now()}) != nil || claims.Expiry == nil {
			return nil, refused
		}
		if fresh, err := p.o.Store.SetIfAbsent(ctx, "assertion:"+id+":"+claims.ID, true, 10*time.Minute); err != nil || !fresh {
			return nil, refused
		}
	}
	return c, nil
}

// holdsKey says whether the certificate's public key is one of the set's.
func holdsKey(keys *jose.JSONWebKeySet, cert *x509.Certificate) bool {
	want, err := (&jose.JSONWebKey{Key: cert.PublicKey}).Thumbprint(crypto.SHA256)
	if err != nil {
		return false
	}
	for _, k := range keys.Keys {
		pub := k.Public()
		if got, err := pub.Thumbprint(crypto.SHA256); err == nil && subtle.ConstantTimeCompare(got, want) == 1 {
			return true
		}
	}
	return false
}

// register is dynamic client registration (RFC 7591).
func (p *Provider) register(w http.ResponseWriter, r *http.Request) {
	fail := func(code, description string) {
		p.writeJSON(w, 400, map[string]string{"error": code, "error_description": description}, "no-store")
	}
	if t := p.o.RegistrationAccessToken; t != "" {
		got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(got), []byte(t)) != 1 {
			w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
			p.writeJSON(w, 401, map[string]string{"error": "invalid_token", "error_description": "An initial access token is required."}, "no-store")
			return
		}
	}
	var c Client
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&c); err != nil {
		fail("invalid_client_metadata", "The body is not client metadata JSON.")
		return
	}
	if len(c.RedirectURIs) == 0 && (c.GrantTypes == nil || slices.Contains(c.GrantTypes, "authorization_code")) {
		fail("invalid_redirect_uri", "redirect_uris is required.")
		return
	}
	for _, u := range c.RedirectURIs {
		if !IsRegistrableRedirectURI(u) {
			fail("invalid_redirect_uri", "A redirect URI is not https, loopback http or a private-use scheme: "+u)
			return
		}
	}
	if c.GrantTypes == nil {
		c.GrantTypes = []string{"authorization_code", "refresh_token"}
	}
	for _, g := range c.GrantTypes {
		if !slices.Contains(p.o.RegistrationGrantTypes, g) {
			fail("invalid_client_metadata", "grant_types not allowed: "+g)
			return
		}
	}
	if c.TokenEndpointAuthMethod == "" {
		c.TokenEndpointAuthMethod = "client_secret_basic"
	}
	if c.TokenEndpointAuthMethod == "private_key_jwt" && c.JWKS == nil && c.JWKSURI == "" {
		fail("invalid_client_metadata", "private_key_jwt needs jwks or jwks_uri.")
		return
	}
	c.ID, c.Secret, c.FirstParty = randomHex(16), "", false
	secret := ""
	if c.usesSecret() {
		secret = random(32)
		c.Secret = HashClientSecret(secret)
	}
	if err := c.prepare(false); err != nil {
		fail("invalid_client_metadata", strings.TrimPrefix(err.Error(), "identityprovider: "))
		return
	}
	if err := p.o.Store.Set(r.Context(), "client:"+c.ID, c, 0); err != nil {
		p.writeError(w, err)
		return
	}
	out := c
	out.Secret = secret
	body, _ := json.Marshal(out)
	var m map[string]any
	_ = json.Unmarshal(body, &m)
	m["client_id_issued_at"] = p.now().Unix()
	if secret != "" {
		m["client_secret_expires_at"] = 0
	}
	p.writeJSON(w, 201, m, "no-store")
}
