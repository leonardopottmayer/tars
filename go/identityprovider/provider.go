package identityprovider

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/identity"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

// Store keeps what the provider issues and remembers: codes, refresh tokens, sessions, interactions, consents and
// registered clients, as JSON under a key. *caching.Cache is one (caching.NewMemory for one process, the Redis
// backend for several); a database adapter implements the same four methods. SetIfAbsent is atomic: it is what makes
// a code, a refresh token or a DPoP proof work once. Entries stored with no TTL (registered clients) must not be
// evicted, so a Redis behind it runs without an eviction policy.
type Store interface {
	Get(ctx context.Context, key string, v any) (bool, error)
	Set(ctx context.Context, key string, v any, ttl time.Duration) error
	SetIfAbsent(ctx context.Context, key string, v any, ttl time.Duration) (bool, error)
	Delete(ctx context.Context, key string) error
}

// Scope is an application scope and what the consent screen says about it.
type Scope struct{ Name, Description string }

// Resource is a resource server a client may name in resource, and the scopes it takes.
type Resource struct {
	URI    string
	Scopes []string
}

// Lifetimes of what the provider issues; zero means the spec's default.
type Lifetimes struct {
	Code, PAR, AccessToken, IDToken, RefreshToken, RefreshIdle, DeviceCode, Interaction, Session time.Duration
}

// Options configure the Provider.
type Options struct {
	// Issuer is iss: the provider's URL, with no path. Its endpoints are /connect/... and /.well-known/... there.
	Issuer string
	// Tokens signs tokens with the ES256 key of spec/tokens.md; its JWK Set is the one published.
	Tokens *identity.Issuer
	// Store keeps what the provider issues. Default: memory, one process, lost on restart.
	Store Store
	// The application's pages, opened with ?interaction={id} (login, consent), and the device page.
	LoginURL, ConsentURL, DeviceURL string
	// Authenticate is who is signed in to the application, for POST /connect/interactions/{id}/login: the
	// application's own access token, usually usercontext.Verifier.Bearer.
	Authenticate usercontext.Authenticator
	// FindAccount is the user's claims (name, email, ...) for UserInfo, or nil for an unknown user.
	FindAccount func(ctx context.Context, subject string) (map[string]any, error)
	// DefaultAudience is aud of an access token requested without resource. Default tars.
	DefaultAudience string
	Clients         []Client
	// Scopes are the application's scopes (notes:read, mcp), with what the consent screen says about each.
	Scopes []Scope
	// Resources are the resource servers a client may name, and the scopes each one takes.
	Resources []Resource
	// RegistrationGrantTypes a dynamically registered client may ask for. Default authorization_code, refresh_token.
	RegistrationGrantTypes []string
	// RegistrationAccessToken, when set, is required as Authorization: Bearer on dynamic registration.
	RegistrationAccessToken string
	// AllowPrivateMetadataHosts lets a Client ID Metadata Document, or a client's jwks_uri, live on a private address
	// (tests, a LAN).
	AllowPrivateMetadataHosts bool
	// TrustClientCertHeader reads the client certificate from Client-Cert (RFC 9440): only behind a proxy that strips
	// it from client requests.
	TrustClientCertHeader bool
	// RequirePAR refuses an authorization request without a request_uri.
	RequirePAR bool
	// Revocations, when set, receives the jti of a revoked access token (POST /connect/revoke).
	Revocations identity.RevocationStore
	Lifetimes   Lifetimes
	// HTTPClient fetches Client ID Metadata Documents and jwks_uri. Default: 5-second timeout, no redirects.
	HTTPClient *http.Client
	Now        func() time.Time
}

// Provider is the OAuth 2.1 authorization server and OpenID Connect provider of spec/identity-provider.md. It is an
// http.Handler for every endpoint, the interactions included; mount it at the issuer's root.
type Provider struct {
	o         Options
	clients   map[string]*Client
	catalog   map[string]string
	resources map[string][]string
	mux       *http.ServeMux
	secure    bool
}

const (
	TokenExchange    = "urn:ietf:params:oauth:grant-type:token-exchange"
	DeviceCodeGrant  = "urn:ietf:params:oauth:grant-type:device_code"
	AccessTokenType  = "urn:ietf:params:oauth:token-type:access_token"
	requestURIPrefix = "urn:ietf:params:oauth:request_uri:"
	assertionType    = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
)

var oidcScopes = []string{"openid", "profile", "email", "offline_access"}

var standardScopes = map[string]string{
	"openid": "Sign you in", "offline_access": "Stay connected when you are away",
	"profile": "Your name and profile", "email": "Your email address",
}

// claimsOf are the claims each OpenID scope releases.
var claimsOf = map[string][]string{
	"openid":  {"sub"},
	"profile": {"name", "given_name", "family_name", "preferred_username", "picture", "locale", "zoneinfo", "updated_at"},
	"email":   {"email", "email_verified"},
}

func orDefault(d, def time.Duration) time.Duration {
	if d == 0 {
		return def
	}
	return d
}

// NewProvider validates the options (fail fast at startup) and builds the provider.
func NewProvider(o Options) (*Provider, error) {
	u, err := url.Parse(o.Issuer)
	if err != nil || !u.IsAbs() || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("identityprovider: Issuer must be an absolute URL with no path")
	}
	o.Issuer = strings.TrimSuffix(o.Issuer, "/")
	if o.Tokens == nil || o.Authenticate == nil || o.FindAccount == nil {
		return nil, errors.New("identityprovider: Tokens, Authenticate and FindAccount are required")
	}
	if _, err := o.Tokens.Discovery(); err != nil {
		return nil, err
	}
	if o.LoginURL == "" || o.ConsentURL == "" || o.DeviceURL == "" {
		return nil, errors.New("identityprovider: LoginURL, ConsentURL and DeviceURL are required")
	}
	if o.Store == nil {
		o.Store = caching.NewMemory(caching.Options{KeyPrefix: "tars-idp"})
	}
	if o.DefaultAudience == "" {
		o.DefaultAudience = "tars"
	}
	if o.RegistrationGrantTypes == nil {
		o.RegistrationGrantTypes = []string{"authorization_code", "refresh_token"}
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	l := &o.Lifetimes
	l.Code, l.PAR = orDefault(l.Code, time.Minute), orDefault(l.PAR, time.Minute)
	l.AccessToken, l.IDToken = orDefault(l.AccessToken, 15*time.Minute), orDefault(l.IDToken, 15*time.Minute)
	l.RefreshToken, l.RefreshIdle = orDefault(l.RefreshToken, 30*24*time.Hour), orDefault(l.RefreshIdle, 14*24*time.Hour)
	l.DeviceCode, l.Interaction = orDefault(l.DeviceCode, 10*time.Minute), orDefault(l.Interaction, 10*time.Minute)
	l.Session = orDefault(l.Session, 14*24*time.Hour)
	if o.HTTPClient == nil {
		o.HTTPClient = &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	p := &Provider{o: o, clients: map[string]*Client{}, catalog: map[string]string{}, resources: map[string][]string{}, secure: u.Scheme == "https"}
	for _, c := range o.Clients {
		c := c
		if err := c.prepare(true); err != nil {
			return nil, err
		}
		if p.clients[c.ID] != nil {
			return nil, fmt.Errorf("identityprovider: client %q appears twice", c.ID)
		}
		p.clients[c.ID] = &c
	}
	for k, v := range standardScopes {
		p.catalog[k] = v
	}
	appScopes := []string{}
	for _, s := range o.Scopes {
		p.catalog[s.Name] = s.Description
		appScopes = append(appScopes, s.Name)
	}
	for _, r := range o.Resources {
		if u, err := url.Parse(r.URI); err != nil || !u.IsAbs() || u.Fragment != "" {
			return nil, fmt.Errorf("identityprovider: resource %q is not an absolute URI without a fragment", r.URI)
		}
		p.resources[r.URI] = r.Scopes
	}
	p.resources[""] = appScopes // the default audience
	p.routes()
	return p, nil
}

func (p *Provider) now() time.Time         { return p.o.Now() }
func (p *Provider) url(path string) string { return p.o.Issuer + path }

func random(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return b64.EncodeToString(b)
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// hashed is how an opaque value is stored: its SHA-256, so a leaked store holds no usable token.
func hashed(v string) string {
	h := sha256.Sum256([]byte(v))
	return hex.EncodeToString(h[:])
}

func (p *Provider) routes() {
	m := http.NewServeMux()
	metadata := func(w http.ResponseWriter, r *http.Request) { p.writeJSON(w, 200, p.Metadata(), "public, max-age=300") }
	m.HandleFunc("GET /.well-known/openid-configuration", metadata)
	m.HandleFunc("GET /.well-known/oauth-authorization-server", metadata)
	m.HandleFunc("GET /.well-known/jwks.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/jwk-set+json")
		w.Header().Set("Cache-Control", "public, max-age=300")
		json.NewEncoder(w).Encode(p.o.Tokens.JWKS())
	})
	m.HandleFunc("/connect/authorize", p.authorize)
	m.HandleFunc("GET /connect/resume", p.resume)
	m.HandleFunc("POST /connect/par", p.par)
	m.HandleFunc("POST /connect/token", p.token)
	m.HandleFunc("POST /connect/introspect", p.introspect)
	m.HandleFunc("POST /connect/revoke", p.revoke)
	m.HandleFunc("/connect/userinfo", p.userinfo)
	m.HandleFunc("POST /connect/device", p.device)
	m.HandleFunc("GET /connect/verify", p.verify)
	m.HandleFunc("POST /connect/register", p.register)
	m.HandleFunc("GET /connect/interactions/{id}", p.interaction)
	m.HandleFunc("POST /connect/interactions/{id}/{action}", p.interaction)
	p.mux = m
}

func (p *Provider) ServeHTTP(w http.ResponseWriter, r *http.Request) { p.mux.ServeHTTP(w, r) }

func (p *Provider) writeJSON(w http.ResponseWriter, status int, body any, cache string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", cache)
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}

// oauthError is an error of a protocol endpoint, in RFC 6749's shape.
type oauthError struct {
	Status      int
	Code        string
	Description string
	basic       bool // invalid_client after HTTP Basic: WWW-Authenticate
}

func (e *oauthError) Error() string { return e.Code + ": " + e.Description }

func fail(status int, code, format string, a ...any) *oauthError {
	return &oauthError{Status: status, Code: code, Description: fmt.Sprintf(format, a...)}
}

func invalidRequest(format string, a ...any) *oauthError {
	return fail(400, "invalid_request", format, a...)
}
func invalidGrant(format string, a ...any) *oauthError {
	return fail(400, "invalid_grant", format, a...)
}

// writeError answers an error of a protocol endpoint; anything not an *oauthError is a 500 server_error.
func (p *Provider) writeError(w http.ResponseWriter, err error) {
	var e *oauthError
	if !errors.As(err, &e) {
		e = fail(500, "server_error", "The provider failed.")
	}
	if e.basic {
		w.Header().Set("WWW-Authenticate", `Basic realm="`+p.o.Issuer+`"`)
	}
	p.writeJSON(w, e.Status, map[string]string{"error": e.Code, "error_description": e.Description}, "no-store")
}

// Metadata is the discovery document, served at both well-known paths.
func (p *Provider) Metadata() map[string]any {
	scopes := slices.Clone(oidcScopes)
	for _, s := range p.o.Scopes {
		scopes = append(scopes, s.Name)
	}
	claims := []string{"sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "amr", "at_hash"}
	for _, s := range []string{"profile", "email"} {
		claims = append(claims, claimsOf[s]...)
	}
	return map[string]any{
		"issuer":                                           p.o.Issuer,
		"jwks_uri":                                         p.url("/.well-known/jwks.json"),
		"authorization_endpoint":                           p.url("/connect/authorize"),
		"token_endpoint":                                   p.url("/connect/token"),
		"introspection_endpoint":                           p.url("/connect/introspect"),
		"revocation_endpoint":                              p.url("/connect/revoke"),
		"userinfo_endpoint":                                p.url("/connect/userinfo"),
		"device_authorization_endpoint":                    p.url("/connect/device"),
		"pushed_authorization_request_endpoint":            p.url("/connect/par"),
		"registration_endpoint":                            p.url("/connect/register"),
		"response_types_supported":                         []string{"code"},
		"response_modes_supported":                         []string{"query", "form_post"},
		"grant_types_supported":                            []string{"authorization_code", "refresh_token", "client_credentials", DeviceCodeGrant, TokenExchange},
		"code_challenge_methods_supported":                 []string{"S256"},
		"token_endpoint_auth_methods_supported":            []string{"client_secret_basic", "client_secret_post", "private_key_jwt", "tls_client_auth", "self_signed_tls_client_auth", "none"},
		"token_endpoint_auth_signing_alg_values_supported": []string{"ES256"},
		"scopes_supported":                                 scopes,
		"claims_supported":                                 claims,
		"subject_types_supported":                          []string{"public"},
		"id_token_signing_alg_values_supported":            []string{"ES256"},
		"authorization_response_iss_parameter_supported":   true,
		"dpop_signing_alg_values_supported":                []string{"ES256"},
		"tls_client_certificate_bound_access_tokens":       true,
		"require_pushed_authorization_requests":            p.o.RequirePAR,
		"client_id_metadata_document_supported":            true,
	}
}
