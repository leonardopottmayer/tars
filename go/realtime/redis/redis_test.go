package redis_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/realtime"
	tarsredis "github.com/leonardopottmayer/tars/go/realtime/redis"
	goredis "github.com/redis/go-redis/v9"
)

// Two hubs on one Redis: a message published on one reaches the other's connections, in the shared format.
func TestBackplane(t *testing.T) {
	url := os.Getenv("REDIS_URL")
	if url == "" {
		t.Skip("REDIS_URL not set")
	}
	opts, err := goredis.ParseURL(url)
	if err != nil {
		t.Fatal(err)
	}
	client := goredis.NewClient(opts)
	defer client.Close()
	channel := "tars:realtime:test:" + time.Now().Format("150405.000000")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	raw := client.Subscribe(ctx, channel)
	defer raw.Close()
	if _, err := raw.Receive(ctx); err != nil {
		t.Fatal(err)
	}
	a := &realtime.Hub{Backplane: &tarsredis.Backplane{Client: client, Channel: channel}}
	b := &realtime.Hub{Backplane: &tarsredis.Backplane{Client: client, Channel: channel}}
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	if err := b.Start(); err != nil {
		t.Fatal(err)
	}
	got := make(chan realtime.Message, 1)
	b.Connect("acme", "42", func(m realtime.Message) { got <- m })
	m, err := a.Publish(ctx, realtime.Target{Tenant: "acme", User: "42"}, "orders.order-paid", map[string]string{"orderId": "42"}, 0)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-got:
		if r.ID != m.ID || string(r.Data) != `{"orderId":"42"}` {
			t.Fatal(r)
		}
	case <-ctx.Done():
		t.Fatal("the message did not arrive")
	}
	msg, err := raw.ReceiveMessage(ctx)
	if err != nil || msg.Payload != string(realtime.BackplaneJSON(realtime.Envelope{Target: realtime.Target{Tenant: "acme", User: "42"}, Message: m})) {
		t.Fatal(msg, err)
	}
}
