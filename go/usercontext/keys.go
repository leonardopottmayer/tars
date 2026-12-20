package usercontext

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-jose/go-jose/v4"
)

// StaticKeySet is a fixed JWKS.
type StaticKeySet jose.JSONWebKeySet

func (s StaticKeySet) Key(_ context.Context, kid string) (*jose.JSONWebKey, error) {
	for _, k := range s.Keys {
		if k.KeyID == kid {
			return &k, nil
		}
	}
	return nil, fmt.Errorf("%w: unknown kid %q", ErrInvalidToken, kid)
}

// RemoteKeySet reads the JWKS of an issuer through OpenID Connect Discovery, caches it, and refetches it once for
// an unknown kid (at most every MinRefresh), so a new key is picked up without a restart.
type RemoteKeySet struct {
	issuer, discoveryPath string
	client                *http.Client
	MinRefresh            time.Duration // default 30 s

	mu      sync.Mutex
	jwksURI string
	keys    jose.JSONWebKeySet
	fetched time.Time
}

// NewRemoteKeySet reads keys from issuer; discoveryPath defaults to /.well-known/openid-configuration.
func NewRemoteKeySet(issuer, discoveryPath string, client *http.Client) *RemoteKeySet {
	if discoveryPath == "" {
		discoveryPath = "/.well-known/openid-configuration"
	}
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return &RemoteKeySet{issuer: strings.TrimSuffix(issuer, "/"), discoveryPath: discoveryPath, client: client, MinRefresh: 30 * time.Second}
}

func (s *RemoteKeySet) Key(ctx context.Context, kid string) (*jose.JSONWebKey, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if k := s.find(kid); k != nil {
		return k, nil
	}
	if !s.fetched.IsZero() && time.Since(s.fetched) < s.MinRefresh {
		return nil, fmt.Errorf("%w: unknown kid %q", ErrInvalidToken, kid)
	}
	if err := s.refresh(ctx); err != nil {
		return nil, err
	}
	if k := s.find(kid); k != nil {
		return k, nil
	}
	return nil, fmt.Errorf("%w: unknown kid %q", ErrInvalidToken, kid)
}

func (s *RemoteKeySet) find(kid string) *jose.JSONWebKey {
	for _, k := range s.keys.Keys {
		if k.KeyID == kid {
			return &k
		}
	}
	return nil
}

func (s *RemoteKeySet) refresh(ctx context.Context) error {
	if s.jwksURI == "" {
		var doc struct {
			JwksURI string `json:"jwks_uri"`
		}
		if err := s.get(ctx, s.issuer+s.discoveryPath, &doc); err != nil {
			return err
		}
		if doc.JwksURI == "" {
			return fmt.Errorf("discovery at %s has no jwks_uri", s.issuer)
		}
		s.jwksURI = doc.JwksURI
	}
	var set jose.JSONWebKeySet
	if err := s.get(ctx, s.jwksURI, &set); err != nil {
		return err
	}
	s.keys, s.fetched = set, time.Now()
	return nil
}

func (s *RemoteKeySet) get(ctx context.Context, url string, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	res, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s answered %d", url, res.StatusCode)
	}
	return json.NewDecoder(res.Body).Decode(v)
}
