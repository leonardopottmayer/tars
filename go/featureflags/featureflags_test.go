package featureflags_test

import (
	"context"
	"errors"
	"testing"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/featureflags"
	"github.com/open-feature/go-sdk/openfeature"
)

func TestFlags(t *testing.T) {
	ctx := context.Background()
	for _, bad := range [][]featureflags.Definition{
		{{Key: " "}}, {{Key: "a"}, {Key: "a"}}, {{Key: "a", Parent: "x"}}, {{Key: "a", Parent: "b"}, {Key: "b", Parent: "a"}},
	} {
		if _, err := featureflags.NewCatalog(bad); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	catalog, err := featureflags.NewCatalog([]featureflags.Definition{{Key: "finances"}, {Key: "finances.import", Parent: "finances"}, {Key: "beta", Off: true}})
	if err != nil {
		t.Fatal(err)
	}
	store := &featureflags.MemoryStore{}
	flags := &featureflags.Flags{Catalog: catalog, Store: store}
	if err := openfeature.SetProviderAndWait(flags); err != nil {
		t.Fatal(err)
	}
	client := openfeature.NewClient("test")
	detail := func(key string) openfeature.BooleanEvaluationDetails {
		d, _ := client.BooleanValueDetails(ctx, key, true, openfeature.EvaluationContext{})
		return d
	}
	if d := detail("finances.import"); !d.Value || d.Reason != openfeature.DefaultReason || d.Variant != "on" {
		t.Fatalf("%+v", d)
	}
	if d := detail("beta"); d.Value {
		t.Fatalf("%+v", d)
	}
	off := false
	store.Set("finances", &off)
	_ = flags.Invalidate(ctx)
	if d := detail("finances.import"); d.Value || d.Reason != openfeature.DisabledReason {
		t.Fatalf("%+v", d)
	}
	if d := detail("finances"); d.Value || d.Reason != openfeature.StaticReason {
		t.Fatalf("%+v", d)
	}
	if d := detail("nope"); !d.Value || d.ErrorCode != openfeature.FlagNotFoundCode {
		t.Fatalf("%+v", d)
	}
	var e *core.Error
	if err := featureflags.Require(ctx, client, "finances.import"); !errors.As(err, &e) || e.Code != core.CodeFeatureDisabled || e.Status() != 404 {
		t.Fatal(err)
	}
	if err := featureflags.Require(ctx, client, "nope"); err == nil {
		t.Fatal("an undeclared flag read as on")
	}
	states, _ := flags.All(ctx)
	if len(states) != 3 || states[0].Override == nil || states[1].Enabled {
		t.Fatalf("%+v", states)
	}
}
