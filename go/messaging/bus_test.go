package messaging_test

import (
	"context"
	"errors"
	"testing"

	"github.com/leonardopottmayer/tars/go/messaging"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/requestcontext"
)

type orderPlaced struct {
	OrderID string `json:"orderId"`
	Total   string `json:"total"`
}

var (
	placed      = messaging.MustEvent[orderPlaced](messaging.Definition{Name: "orders.order-placed"})
	interaction = messaging.MustEvent[map[string]string](messaging.Definition{Name: "inbound.interaction", Keyed: true, Format: messaging.CloudEventsFormat})
)

func TestBus(t *testing.T) {
	transport := &messaging.MemoryTransport{}
	bus := messaging.NewBus(messaging.Options{Transport: transport, Source: "pandora/orders", Retries: 1, RetryDelay: 1})
	var got []string
	_ = messaging.Subscribe(bus, placed, "", func(ctx context.Context, o orderPlaced, e messaging.Envelope) error {
		got = append(got, o.OrderID+"|"+requestcontext.CorrelationID(ctx)+"|"+multitenancy.KeyOf(ctx)+"|"+e.Source)
		return nil
	})
	_ = messaging.Subscribe(bus, interaction, "agenda.#", func(ctx context.Context, m map[string]string, e messaging.Envelope) error {
		got = append(got, "agenda:"+m["text"]+"|"+e.RoutingKey)
		return nil
	})
	attempts := 0
	failing := messaging.MustEvent[int](messaging.Definition{Name: "orders.always-fails"})
	_ = messaging.Subscribe(bus, failing, "", func(context.Context, int, messaging.Envelope) error { attempts++; return errors.New("boom") })
	if err := bus.Start(context.Background()); err != nil {
		t.Fatal(err)
	}

	ctx := requestcontext.With(context.Background(), requestcontext.Context{CorrelationID: "corr-1"})
	ctx = multitenancy.With(ctx, &multitenancy.Tenant{Key: "acme"})
	if err := messaging.Publish(ctx, bus, placed, orderPlaced{OrderID: "1", Total: "149.90"}, messaging.PublishOptions{}); err != nil {
		t.Fatal(err)
	}
	_ = messaging.Publish(ctx, bus, interaction, map[string]string{"text": "done"}, messaging.PublishOptions{Key: messaging.Key("agenda.task_done")})
	_ = messaging.Publish(ctx, bus, interaction, map[string]string{"text": "x"}, messaging.PublishOptions{Key: messaging.Key("finances.x")})
	_ = messaging.Publish(ctx, bus, failing, 1, messaging.PublishOptions{})

	want := []string{"1|corr-1|acme|pandora/orders", "agenda:done|inbound.interaction.agenda.task_done"}
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatal(got)
	}
	if attempts != 2 || len(transport.DeadLetters) != 1 {
		t.Fatal(attempts, len(transport.DeadLetters))
	}
	if err := messaging.Publish(ctx, bus, interaction, nil, messaging.PublishOptions{}); err == nil {
		t.Fatal("keyed without key")
	}
	if err := messaging.Publish(ctx, bus, placed, orderPlaced{}, messaging.PublishOptions{Key: messaging.Key("x")}); err == nil {
		t.Fatal("broadcast with key")
	}
	doc := messaging.AsyncAPI(messaging.AsyncAPIOptions{Title: "orders", Version: "1", Publishes: []messaging.Definition{placed.Definition, interaction.Definition}})
	if doc["channels"].(map[string]any)["inbound.interaction"].(map[string]any)["address"] != "inbound.interaction.{suffix}" {
		t.Fatal(doc)
	}
}
