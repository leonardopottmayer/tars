// Package rabbitmq is the RabbitMQ transport of the messaging package (github.com/rabbitmq/amqp091-go), with the
// topology of the .NET and Node packages: an exchange named after each event (fanout for a broadcast event, topic for
// a keyed one) and one durable queue per service bound to the events it consumes; what fails for good goes to
// {queue}.dlq. Publishing waits for the broker's confirm.
package rabbitmq

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/leonardopottmayer/tars/go/messaging"
	amqp "github.com/rabbitmq/amqp091-go"
)

// Options configure the transport.
type Options struct {
	URL         string // amqp://user:pass@host:5672/vhost
	Queue       string // this service's queue: every subscription is bound to it ("orders-api")
	Concurrency int    // messages handled at once; default 10, the prefetch is twice that
}

// Transport is the RabbitMQ transport.
// ponytail: no automatic reconnection; a dropped connection fails Check and publishes until the process restarts.
// Add a reconnect loop if brokers restart under running services.
type Transport struct {
	o        Options
	conn     *amqp.Connection
	mu       sync.Mutex // guards pub and declared
	pub      *amqp.Channel
	confirms chan amqp.Confirmation
	declared map[string]bool
	consume  *amqp.Channel
	wg       sync.WaitGroup
}

// New connects to the broker.
func New(o Options) (*Transport, error) {
	if o.Concurrency <= 0 {
		o.Concurrency = 10
	}
	conn, err := amqp.Dial(o.URL)
	if err != nil {
		return nil, err
	}
	pub, err := conn.Channel()
	if err == nil {
		err = pub.Confirm(false)
	}
	if err != nil {
		conn.Close()
		return nil, err
	}
	return &Transport{o: o, conn: conn, pub: pub, confirms: pub.NotifyPublish(make(chan amqp.Confirmation, 1)), declared: map[string]bool{}}, nil
}

func (*Transport) KeyedRouting() bool { return true }

func kind(keyed bool) string {
	if keyed {
		return amqp.ExchangeTopic
	}
	return amqp.ExchangeFanout
}

// Publish declares the event's exchange (once per process) and publishes, waiting for the confirm.
func (t *Transport) Publish(ctx context.Context, m messaging.OutgoingMessage) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.declared[m.Name] {
		if err := t.pub.ExchangeDeclare(m.Name, kind(m.Keyed), true, false, false, false, nil); err != nil {
			return err
		}
		t.declared[m.Name] = true
	}
	err := t.pub.PublishWithContext(ctx, m.Name, m.RoutingKey, false, false, amqp.Publishing{
		ContentType: m.ContentType, DeliveryMode: amqp.Persistent, MessageId: m.EventID, Body: m.Body,
	})
	if err != nil {
		return err
	}
	select {
	case c := <-t.confirms:
		if !c.Ack {
			return errors.New("rabbitmq: the broker refused the message")
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Start declares the service's queue, its dead-letter queue and the bindings, and consumes.
func (t *Transport) Start(ctx context.Context, bindings []messaging.Binding, deliver messaging.Delivery) error {
	if len(bindings) == 0 {
		return nil
	}
	ch, err := t.conn.Channel()
	if err != nil {
		return err
	}
	t.consume = ch
	dlq := t.o.Queue + ".dlq"
	if _, err := ch.QueueDeclare(dlq, true, false, false, false, nil); err != nil {
		return err
	}
	if _, err := ch.QueueDeclare(t.o.Queue, true, false, false, false, amqp.Table{
		"x-dead-letter-exchange": "", "x-dead-letter-routing-key": dlq,
	}); err != nil {
		return err
	}
	for _, b := range bindings {
		if err := ch.ExchangeDeclare(b.Name, kind(b.Keyed), true, false, false, false, nil); err != nil {
			return err
		}
		key := "" // a fanout exchange ignores the key
		if b.Keyed {
			key = b.Pattern
			if key == "" {
				key = "#"
			}
		}
		if err := ch.QueueBind(t.o.Queue, key, b.Name, false, nil); err != nil {
			return fmt.Errorf("rabbitmq: binding %s: %w", b.Name, err)
		}
	}
	if err := ch.Qos(t.o.Concurrency*2, 0, false); err != nil {
		return err
	}
	deliveries, err := ch.Consume(t.o.Queue, "", false, false, false, false, nil)
	if err != nil {
		return err
	}
	for range t.o.Concurrency {
		t.wg.Add(1)
		go func() {
			defer t.wg.Done()
			for d := range deliveries {
				if err := deliver(context.Background(), d.ContentType, d.Body); err != nil {
					_ = d.Nack(false, false) // to the dead-letter queue
				} else {
					_ = d.Ack(false)
				}
			}
		}()
	}
	return nil
}

// Close stops consuming, waits for the handlers running, and closes the connection.
func (t *Transport) Close() error {
	if t.consume != nil {
		_ = t.consume.Close()
	}
	t.wg.Wait()
	return t.conn.Close()
}

// Check is a readiness check for the health package: fails while the connection is closed.
func (t *Transport) Check(context.Context) error {
	if t.conn.IsClosed() {
		return errors.New("rabbitmq: connection closed")
	}
	return nil
}
