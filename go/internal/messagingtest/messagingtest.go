// Package messagingtest checks a messaging.Transport against a real broker.
package messagingtest

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/messaging"
	"github.com/leonardopottmayer/tars/go/requestcontext"
)

type payload struct {
	N int `json:"n"`
}

// Run publishes through transport and expects the bus to deliver, keeping the correlation id; a failing handler's
// event must not be delivered again (it is dead-lettered). keyed tests a keyed event with a pattern.
func Run(t *testing.T, transport messaging.Transport, keyed bool) {
	suffix := uuid.NewString()[:8]
	ev := messaging.MustEvent[payload](messaging.Definition{Name: "tars-go-test.ping-" + suffix})
	fails := messaging.MustEvent[payload](messaging.Definition{Name: "tars-go-test.fail-" + suffix})
	bus := messaging.NewBus(messaging.Options{Transport: transport, Source: "tars/test", Retries: 1, RetryDelay: time.Millisecond})
	got := make(chan string, 10)
	_ = messaging.Subscribe(bus, ev, "", func(ctx context.Context, p payload, e messaging.Envelope) error {
		got <- requestcontext.CorrelationID(ctx)
		return nil
	})
	var mu sync.Mutex
	attempts := 0
	_ = messaging.Subscribe(bus, fails, "", func(context.Context, payload, messaging.Envelope) error {
		mu.Lock()
		attempts++
		mu.Unlock()
		return errors.New("boom")
	})
	var kev messaging.Event[payload]
	if keyed {
		kev = messaging.MustEvent[payload](messaging.Definition{Name: "tars-go-test.keyed-" + suffix, Keyed: true, Format: messaging.CloudEventsFormat})
		_ = messaging.Subscribe(bus, kev, "agenda.*", func(ctx context.Context, p payload, e messaging.Envelope) error {
			got <- e.RoutingKey
			return nil
		})
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := bus.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer bus.Close()
	pctx := requestcontext.With(ctx, requestcontext.Context{CorrelationID: "corr-" + suffix})
	if err := messaging.Publish(pctx, bus, ev, payload{1}, messaging.PublishOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := messaging.Publish(pctx, bus, fails, payload{2}, messaging.PublishOptions{}); err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{"corr-" + suffix: true}
	if keyed {
		_ = messaging.Publish(pctx, bus, kev, payload{3}, messaging.PublishOptions{Key: messaging.Key("other.x")})
		if err := messaging.Publish(pctx, bus, kev, payload{3}, messaging.PublishOptions{Key: messaging.Key("agenda.done")}); err != nil {
			t.Fatal(err)
		}
		want["tars-go-test.keyed-"+suffix+".agenda.done"] = true
	}
	for range want {
		select {
		case v := <-got:
			if !want[v] {
				t.Fatal("unexpected", v)
			}
		case <-ctx.Done():
			t.Fatal("no delivery")
		}
	}
	time.Sleep(time.Second)
	select {
	case v := <-got:
		t.Fatal("delivered twice or unwanted key", v)
	default:
	}
	mu.Lock()
	defer mu.Unlock()
	if attempts != 2 {
		t.Fatal("attempts", attempts)
	}
}
