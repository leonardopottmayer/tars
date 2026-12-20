package identity

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"github.com/leonardopottmayer/tars/go/web"
)

// Resolve functions answer who signed in, or nil to refuse.
type (
	PasswordResolver func(ctx context.Context, username, password string) (*AuthenticationResult, error)
	APIKeyResolver   func(ctx context.Context, key string) (*AuthenticationResult, error)
	PayloadResolver  func(ctx context.Context, payload map[string]any) (*AuthenticationResult, error)
	RefreshResolver  func(ctx context.Context, subject string, claims map[string]any) (*AuthenticationResult, error)
	MagicLinkSender  func(ctx context.Context, target, link string, expiresAt time.Time) error
	DeliveryMode     string
)

// How tokens reach the client.
const (
	Header DeliveryMode = "header" // Authorization and X-Refresh-Token response headers
	Cookie DeliveryMode = "cookie" // HttpOnly cookies
	Body   DeliveryMode = "body"   // access_token and refresh_token in the JSON body
	Hybrid DeliveryMode = "hybrid" // cookie for browsers (X-Client-Type: web, or a cookie), header otherwise
)

// Delivery configures how tokens are sent; zero values take the defaults of .NET and Node.
type Delivery struct {
	Mode                            DeliveryMode // default Header
	AccessCookie, RefreshCookie     string       // tars.at, tars.rt
	CookiePath, RefreshCookiePath   string       // /, the cookie path
	SameSite                        http.SameSite
	Insecure                        bool   // drop Secure, for http on localhost
	RefreshHeader, ClientTypeHeader string // x-refresh-token, x-client-type
}

// MagicLinkOptions enable the magic-link sign-in.
type MagicLinkOptions struct {
	Links          *MagicLinks
	Send           MagicLinkSender
	Resolve        PayloadResolver
	BaseURL        string
	TokenParameter string // default token
}

// Endpoints are the sign-in routes under BasePath (default /identity) and the discovery and JWKS documents.
type Endpoints struct {
	Issuer                  *Issuer
	Refresh                 *RefreshTokens
	Password                PasswordResolver
	APIKey                  APIKeyResolver
	APIKeyHeader            string // default x-api-key
	MagicLink               *MagicLinkOptions
	OnRefresh               RefreshResolver
	OnSignOut               func(ctx context.Context, subject string) error
	Revocation              RevocationStore
	RevokeSessions          bool // sign-out also bumps the session version
	Delivery                Delivery
	BasePath                string
	AllowedReturnURLOrigins []string
	Web                     web.Options
}

var limits = struct{ username, password, target, returnURL, apiKey int }{256, 1024, 512, 2048, 512}

func invalid(detail string) error { return core.NewValidation(nil, "", detail) }
func refused() error              { return core.NewUnauthorized("", "Authentication failed.") }

func tooLong(name, v string, max int) error {
	if len(v) > max {
		return invalid(fmt.Sprintf("%s cannot exceed %d characters.", name, max))
	}
	return nil
}

func (e *Endpoints) d() Delivery {
	d := e.Delivery
	def := func(s *string, v string) {
		if *s == "" {
			*s = v
		}
	}
	def((*string)(&d.Mode), string(Header))
	def(&d.AccessCookie, "tars.at")
	def(&d.RefreshCookie, "tars.rt")
	def(&d.CookiePath, "/")
	def(&d.RefreshCookiePath, d.CookiePath)
	def(&d.RefreshHeader, "x-refresh-token")
	def(&d.ClientTypeHeader, "x-client-type")
	if d.SameSite == 0 {
		d.SameSite = http.SameSiteLaxMode
	}
	return d
}

func (e *Endpoints) mode(r *http.Request) DeliveryMode {
	d := e.d()
	if d.Mode != Hybrid {
		return d.Mode
	}
	switch strings.ToLower(r.Header.Get(d.ClientTypeHeader)) {
	case "api":
		return Header
	case "web":
		return Cookie
	}
	if r.Header.Get("authorization") != "" {
		return Header
	}
	if c, err := r.Cookie(d.AccessCookie); err == nil && c.Value != "" {
		return Cookie
	}
	return Header
}

func (e *Endpoints) cookie(name, value, path string, expires time.Time) *http.Cookie {
	d := e.d()
	return &http.Cookie{Name: name, Value: value, Path: path, Expires: expires, HttpOnly: true, Secure: !d.Insecure, SameSite: d.SameSite}
}

func (e *Endpoints) issue(w http.ResponseWriter, r *http.Request, res *AuthenticationResult, withRefresh bool) error {
	t, err := e.Issuer.Issue(*res)
	if err != nil {
		return err
	}
	var rt string
	var rtExp time.Time
	if e.Refresh != nil && withRefresh {
		if rt, rtExp, err = e.Refresh.Issue(r.Context(), res.Subject, res.Claims, nil); err != nil {
			return err
		}
	}
	d := e.d()
	w.Header().Set("cache-control", "no-store")
	switch e.mode(r) {
	case Body:
		var refresh any
		if rt != "" {
			refresh = rt
		}
		return web.JSON(w, 200, map[string]any{"access_token": t.AccessToken, "refresh_token": refresh, "expires_at": t.ExpiresAt, "token_type": "Bearer"})
	case Cookie:
		http.SetCookie(w, e.cookie(d.AccessCookie, t.AccessToken, d.CookiePath, time.Unix(t.ExpiresAt, 0)))
		if rt != "" {
			http.SetCookie(w, e.cookie(d.RefreshCookie, rt, d.RefreshCookiePath, rtExp))
		}
	default:
		w.Header().Set("authorization", "Bearer "+t.AccessToken)
		if rt != "" {
			w.Header().Set(d.RefreshHeader, rt)
		}
	}
	return web.JSON(w, 200, map[string]any{"message": "Signed in.", "expiresAt": t.ExpiresAt})
}

func (e *Endpoints) allowedReturnURL(s string) bool {
	if strings.HasPrefix(s, "/") {
		return len(s) == 1 || (s[1] != '/' && s[1] != '\\')
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return false
	}
	origin := strings.ToLower(u.Scheme + "://" + u.Host)
	for _, o := range e.AllowedReturnURLOrigins {
		if strings.ToLower(strings.TrimSuffix(o, "/")) == origin {
			return true
		}
	}
	return false
}

func body(r *http.Request) map[string]any {
	var m map[string]any
	_ = json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<16)).Decode(&m)
	if m == nil {
		m = map[string]any{}
	}
	return m
}

func text(v any) string {
	s, _ := v.(string)
	if strings.TrimSpace(s) == "" {
		return ""
	}
	return s
}

func (e *Endpoints) refreshToken(r *http.Request) string {
	d := e.d()
	if t := strings.TrimSpace(r.Header.Get(d.RefreshHeader)); t != "" {
		return t
	}
	if c, err := r.Cookie(d.RefreshCookie); err == nil {
		return c.Value
	}
	return ""
}

func orRefused(res *AuthenticationResult, err error) (*AuthenticationResult, error) {
	if err == nil && res == nil {
		err = refused()
	}
	return res, err
}

// Handler serves the routes; mount it behind usercontext.Middleware so sign-out knows the user. 401s carry
// WWW-Authenticate: Bearer.
func (e *Endpoints) Handler() http.Handler {
	base := strings.TrimSuffix(e.BasePath, "/")
	if e.BasePath == "" {
		base = "/identity"
	}
	o := e.Web
	handle := func(h web.HandlerFunc) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if err := h(w, r); err != nil {
				if ce, ok := core.AsError(err); ok && ce.Status() == 401 {
					w.Header().Set("www-authenticate", "Bearer")
				}
				o.WriteError(w, r, err)
			}
		})
	}
	mux := http.NewServeMux()
	if e.Password != nil {
		mux.Handle("POST "+base+"/sign-in/password", handle(func(w http.ResponseWriter, r *http.Request) error {
			b := body(r)
			user, pass := text(b["username"]), text(b["password"])
			if user == "" || pass == "" {
				return invalid("Username and Password are required.")
			}
			if err := tooLong("Username", user, limits.username); err != nil {
				return err
			}
			if err := tooLong("Password", pass, limits.password); err != nil {
				return err
			}
			res, err := orRefused(e.Password(r.Context(), user, pass))
			if err != nil {
				return err
			}
			return e.issue(w, r, res, true)
		}))
	}
	if e.APIKey != nil {
		h := e.APIKeyHeader
		if h == "" {
			h = "x-api-key"
		}
		mux.Handle("POST "+base+"/sign-in/api-key", handle(func(w http.ResponseWriter, r *http.Request) error {
			key := strings.TrimSpace(r.Header.Get(h))
			if key == "" {
				return invalid(h + " header is required.")
			}
			if err := tooLong("API key", key, limits.apiKey); err != nil {
				return err
			}
			res, err := orRefused(e.APIKey(r.Context(), key))
			if err != nil {
				return err
			}
			return e.issue(w, r, res, true)
		}))
	}
	if m := e.MagicLink; m != nil {
		param := m.TokenParameter
		if param == "" {
			param = "token"
		}
		mux.Handle("POST "+base+"/sign-in/magic-link/request", handle(func(w http.ResponseWriter, r *http.Request) error {
			b := body(r)
			target, returnURL := text(b["target"]), text(b["returnUrl"])
			if target == "" {
				return invalid("Target is required.")
			}
			if err := tooLong("Target", target, limits.target); err != nil {
				return err
			}
			if err := tooLong("ReturnUrl", returnURL, limits.returnURL); err != nil {
				return err
			}
			if returnURL != "" && !e.allowedReturnURL(returnURL) {
				return invalid("ReturnUrl must be a local path or an allowed origin.")
			}
			payload := map[string]any{"target": target}
			if returnURL != "" {
				payload["returnUrl"] = returnURL
			}
			token, exp, err := m.Links.Issue(r.Context(), payload)
			if err != nil {
				return err
			}
			u, err := url.Parse(m.BaseURL)
			if err != nil {
				return err
			}
			q := u.Query()
			q.Set(param, token)
			u.RawQuery = q.Encode()
			if err := m.Send(r.Context(), target, u.String(), exp); err != nil {
				return err
			}
			return web.JSON(w, 200, map[string]any{"message": "Magic link sent.", "expiresAt": exp.UTC().Format("2006-01-02T15:04:05.000Z")})
		}))
		mux.Handle("POST "+base+"/sign-in/magic-link/consume", handle(func(w http.ResponseWriter, r *http.Request) error {
			token := text(body(r)["token"])
			if token == "" {
				token = r.URL.Query().Get("token")
			}
			if token == "" {
				return invalid("Token is required.")
			}
			payload, err := m.Links.Consume(r.Context(), token)
			if err != nil {
				return err
			}
			if payload == nil {
				return refused()
			}
			res, err := orRefused(m.Resolve(r.Context(), payload))
			if err != nil {
				return err
			}
			return e.issue(w, r, res, true)
		}))
	}
	if e.Refresh != nil {
		mux.Handle("POST "+base+"/refresh", handle(func(w http.ResponseWriter, r *http.Request) error {
			token := e.refreshToken(r)
			if token == "" {
				return invalid("Refresh token is required.")
			}
			p, rotate, err := e.Refresh.Consume(r.Context(), token)
			if err != nil {
				return err
			}
			if p == nil {
				return refused()
			}
			res := &AuthenticationResult{Subject: p.Subject, Claims: p.Claims}
			if e.OnRefresh != nil {
				if res, err = orRefused(e.OnRefresh(r.Context(), p.Subject, p.Claims)); err != nil {
					return err
				}
			}
			return e.issue(w, r, res, rotate)
		}))
	}
	mux.Handle("POST "+base+"/sign-out", handle(func(w http.ResponseWriter, r *http.Request) error {
		u := usercontext.From(r.Context())
		if u == nil {
			return core.NewUnauthorized("", "")
		}
		ctx := r.Context()
		if e.OnSignOut != nil {
			if err := e.OnSignOut(ctx, u.ID); err != nil {
				return err
			}
		}
		if rt := e.refreshToken(r); rt != "" && e.Refresh != nil {
			if err := e.Refresh.Revoke(ctx, rt); err != nil {
				return err
			}
		}
		if e.Revocation != nil {
			jti, _ := u.Claims["jti"].(string)
			if exp, ok := u.Claims["exp"].(float64); ok && jti != "" {
				if err := e.Revocation.RevokeJTI(ctx, jti, time.Unix(int64(exp), 0)); err != nil {
					return err
				}
			}
			if e.RevokeSessions {
				if _, err := e.Revocation.IncrementSessionVersion(ctx, u.ID); err != nil {
					return err
				}
			}
		}
		if d := e.d(); d.Mode == Cookie || d.Mode == Hybrid {
			for _, c := range [][2]string{{d.AccessCookie, d.CookiePath}, {d.RefreshCookie, d.RefreshCookiePath}} {
				ck := e.cookie(c[0], "", c[1], time.Time{})
				ck.MaxAge = -1
				http.SetCookie(w, ck)
			}
		}
		return web.JSON(w, 200, map[string]string{"message": "Signed out."})
	}))
	if doc, err := e.Issuer.Discovery(); err == nil {
		u, _ := url.Parse(doc["issuer"])
		path := strings.TrimSuffix(u.Path, "/")
		mux.HandleFunc("GET "+path+DiscoveryPath, func(w http.ResponseWriter, r *http.Request) { _ = web.JSON(w, 200, doc) })
		mux.HandleFunc("GET "+path+JWKSPath, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("content-type", "application/jwk-set+json")
			_ = json.NewEncoder(w).Encode(e.Issuer.JWKS())
		})
	}
	return mux
}
