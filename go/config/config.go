// Package config reads typed configuration from environment variables and validates it at startup. Sections are
// separated by "__", as in .NET and Node: TARS__CACHING__DEFAULT_TTL_SECONDS. Fields name their variable with the
// `env` tag and nested sections with `envPrefix` (github.com/caarlos0/env); `required` and `envDefault` work as there.
package config

import (
	"fmt"

	"github.com/caarlos0/env/v11"
)

// Validator is implemented by a configuration that checks itself after loading.
type Validator interface{ Validate() error }

// Load reads the variables that start with prefix + "__" (all of them when prefix is empty) into a T, and fails
// when a value is missing or wrong, or when T's Validate fails.
func Load[T any](prefix string, environ map[string]string) (T, error) {
	var cfg T
	o := env.Options{}
	if prefix != "" {
		o.Prefix = prefix + "__"
	}
	if environ != nil {
		o.Environment = environ
	}
	if err := env.ParseWithOptions(&cfg, o); err != nil {
		return cfg, fmt.Errorf("invalid configuration (%s): %w", prefix, err)
	}
	if v, ok := any(&cfg).(Validator); ok {
		if err := v.Validate(); err != nil {
			return cfg, fmt.Errorf("invalid configuration (%s): %w", prefix, err)
		}
	}
	return cfg, nil
}

// MustLoad is Load that panics, for main.
func MustLoad[T any](prefix string) T {
	cfg, err := Load[T](prefix, nil)
	if err != nil {
		panic(err)
	}
	return cfg
}
