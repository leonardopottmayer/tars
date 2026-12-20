package dataprotection_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/leonardopottmayer/tars/go/dataprotection"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
)

func TestVectors(t *testing.T) {
	var v struct {
		Keys      map[string]string
		Unprotect []struct {
			Protected, Context, Plaintext string
			Fails                         bool
		}
	}
	conformance.Load(t, "protected-data", &v)
	p, err := dataprotection.New(v.Keys, "v1")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range v.Unprotect {
		got, err := p.Unprotect(c.Protected, c.Context)
		if c.Fails {
			if err == nil || !errors.Is(err, dataprotection.ErrUnprotect) {
				t.Errorf("%s: accepted", c.Protected)
			}
			continue
		}
		if err != nil || got != c.Plaintext {
			t.Errorf("%s: %q %v", c.Protected, got, err)
		}
	}
	for _, active := range []string{"v1", "v2"} {
		p, _ := dataprotection.New(v.Keys, active)
		s := p.Protect("secret ✓", "ctx")
		if !strings.HasPrefix(s, active+".") {
			t.Fatal(s)
		}
		if got, err := p.Unprotect(s, "ctx"); err != nil || got != "secret ✓" {
			t.Fatal(got, err)
		}
		if _, err := p.Unprotect(s, "other"); err == nil {
			t.Fatal("other context accepted")
		}
	}
	if _, err := dataprotection.New(map[string]string{"a.b": v.Keys["v1"]}, "a.b"); err == nil {
		t.Fatal("dotted version accepted")
	}
}
