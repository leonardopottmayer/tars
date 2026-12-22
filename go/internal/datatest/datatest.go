// Package datatest checks an outbox and an inbox store against a real database.
package datatest

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/data"
	"github.com/leonardopottmayer/tars/go/messaging"
)

type sent struct {
	got  []messaging.OutgoingMessage
	fail bool
}

func (s *sent) Publish(_ context.Context, m messaging.OutgoingMessage) error {
	if s.fail {
		return errors.New("broker down")
	}
	s.got = append(s.got, m)
	return nil
}

func Run(t *testing.T, db data.UnitOfWork, outbox data.OutboxStore, inbox data.InboxStore) {
	ctx := context.Background()
	bus := messaging.NewBus(messaging.Options{Transport: &messaging.MemoryTransport{}, Publisher: data.Outbox{Store: outbox, UnitOfWork: db}, Source: "tars/test"})
	ev := messaging.MustEvent[map[string]string](messaging.Definition{Name: "orders.order-paid"})
	keyed := messaging.MustEvent[int](messaging.Definition{Name: "inbound.interaction", Keyed: true})

	if err := db.Run(ctx, func(ctx context.Context) error {
		if err := messaging.Publish(ctx, bus, ev, map[string]string{"orderId": "1"}, messaging.PublishOptions{}); err != nil {
			return err
		}
		return messaging.Publish(ctx, bus, keyed, 7, messaging.PublishOptions{Key: messaging.Key("agenda.done")})
	}); err != nil {
		t.Fatal(err)
	}
	_ = db.Run(ctx, func(ctx context.Context) error {
		_ = messaging.Publish(ctx, bus, ev, map[string]string{"orderId": "rolled-back"}, messaging.PublishOptions{})
		return errors.New("rollback")
	})

	broker := &sent{fail: true}
	relay := data.NewRelay(data.RelayOptions{Store: outbox, Transport: broker, Backoff: func(int) time.Duration { return 0 }, Retention: time.Nanosecond})
	if n, err := relay.DrainOnce(ctx); n != 0 || err != nil {
		t.Fatal(n, err)
	}
	broker.fail = false
	time.Sleep(10 * time.Millisecond)
	if n, err := relay.DrainOnce(ctx); n != 2 || err != nil {
		t.Fatal("drain", n, err)
	}
	if n, _ := relay.DrainOnce(ctx); n != 0 {
		t.Fatal("drained twice", n)
	}
	m := broker.got[1]
	if !m.Keyed || m.RoutingKey != "inbound.interaction.agenda.done" || m.ContentType != messaging.TarsFormat.ContentType() || len(m.EventID) != 36 {
		t.Fatalf("%+v", m)
	}
	e, err := messaging.TarsFormat.Read(broker.got[0].Body)
	if err != nil || e.ID != broker.got[0].EventID || string(e.Data) != `{"orderId":"1"}` {
		t.Fatal(e, err)
	}
	time.Sleep(10 * time.Millisecond)
	if n, err := relay.PurgeOnce(ctx); n != 2 || err != nil {
		t.Fatal("purge", n, err)
	}

	calls := 0
	h := data.WithInbox(db, inbox, "billing.charge-order", func(context.Context, int, messaging.Envelope) error { calls++; return nil })
	env := messaging.Envelope{ID: "0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e", Name: "orders.order-paid"}
	for range 2 {
		if err := h(ctx, 1, env); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 1 {
		t.Fatal("inbox calls", calls)
	}
}
