package scim_test

import (
	"encoding/json"
	"errors"
	"reflect"
	"strconv"
	"testing"

	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/scim"
)

func roundTrip(v any) any {
	b, _ := json.Marshal(v)
	var out any
	_ = json.Unmarshal(b, &out)
	return out
}

func TestConformance(t *testing.T) {
	var v struct {
		Filters []struct {
			Filter string
			Tree   any
		}
		InvalidFilters []struct{ Filter, Reason string }
		User, Group    map[string]any
		Patches        []struct {
			Reason, Resource string
			Operations       []any
			Result           map[string]any
			Status           string
			ScimType         *string
		}
	}
	conformance.Load(t, "scim", &v)
	for _, c := range v.Filters {
		f, err := scim.ParseFilter(c.Filter)
		if err != nil || !reflect.DeepEqual(roundTrip(f), c.Tree) {
			t.Errorf("filter %s: %v", c.Filter, err)
		}
	}
	for _, c := range v.InvalidFilters {
		var e *scim.Error
		if _, err := scim.ParseFilter(c.Filter); !errors.As(err, &e) || e.Status != 400 || e.ScimType != "invalidFilter" {
			t.Errorf("invalid filter %s (%s): %v", c.Filter, c.Reason, err)
		}
	}
	for _, c := range v.Patches {
		resource, kind := v.User, scim.User
		if c.Resource == "group" {
			resource, kind = v.Group, scim.Group
		}
		before := roundTrip(resource)
		got, err := scim.ApplyPatch(resource, map[string]any{"Operations": c.Operations}, kind)
		if !reflect.DeepEqual(roundTrip(resource), before) {
			t.Errorf("%s: the resource changed", c.Reason)
		}
		if c.Status != "" {
			var e *scim.Error
			want := ""
			if c.ScimType != nil {
				want = *c.ScimType
			}
			if !errors.As(err, &e) || strconv.Itoa(e.Status) != c.Status || e.ScimType != want {
				t.Errorf("%s: %v", c.Reason, err)
			}
			continue
		}
		if err != nil || !reflect.DeepEqual(roundTrip(got), roundTrip(c.Result)) {
			b, _ := json.Marshal(got)
			t.Errorf("%s: %s %v", c.Reason, b, err)
		}
	}
}

func TestMatches(t *testing.T) {
	user := map[string]any{"userName": "Ana", "emails": []any{map[string]any{"value": "ana@example.com", "type": "work"}},
		"meta": map[string]any{"lastModified": "2026-01-01T00:00:00Z"}}
	for filter, want := range map[string]bool{
		`userName eq "ana"`:                             true,
		`emails[type eq "work" and value co "example"]`: true,
		`emails co "example.org"`:                       false,
		`meta.lastModified gt "2025-12-31T23:59:59Z"`:   true,
		`displayName pr`:                                false,
		`not (userName sw "B")`:                         true,
	} {
		f, err := scim.ParseFilter(filter)
		if err == nil {
			err = scim.CheckFilter(f, scim.User, nil)
		}
		if err != nil {
			t.Fatal(filter, err)
		}
		if scim.Matches(f, user, scim.User, nil) != want {
			t.Errorf("%s", filter)
		}
	}
}
