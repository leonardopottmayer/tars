package config_test

import (
	"errors"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/config"
)

type caching struct {
	DefaultTTL time.Duration `env:"DEFAULT_TTL" envDefault:"1m"`
	RedisURL   string        `env:"REDIS_URL,required"`
}

type settings struct {
	Caching caching `envPrefix:"CACHING__"`
	Port    int     `env:"PORT" envDefault:"8080"`
}

func (s *settings) Validate() error {
	if s.Port <= 0 {
		return errors.New("PORT must be positive")
	}
	return nil
}

func TestLoad(t *testing.T) {
	s, err := config.Load[settings]("TARS", map[string]string{"TARS__CACHING__REDIS_URL": "redis://x", "TARS__CACHING__DEFAULT_TTL": "30s"})
	if err != nil || s.Caching.RedisURL != "redis://x" || s.Caching.DefaultTTL != 30*time.Second || s.Port != 8080 {
		t.Fatal(s, err)
	}
	if _, err := config.Load[settings]("TARS", map[string]string{}); err == nil {
		t.Fatal("missing required value passed")
	}
	if _, err := config.Load[settings]("TARS", map[string]string{"TARS__CACHING__REDIS_URL": "x", "TARS__PORT": "-1"}); err == nil {
		t.Fatal("validation passed")
	}
}
