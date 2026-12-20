// Package kafka is the Kafka transport of the messaging package (github.com/twmb/franz-go): a topic named after each
// event, a consumer group per service, the format in the content-type header, offsets from the beginning for a new
// group (at-least-once). What fails for good is copied to {group}.dlq with the original topic in
// tars-dead-letter-topic, and committed. Kafka can't filter by routing key, so keyed events are refused.
package kafka

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/leonardopottmayer/tars/go/messaging"
	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kerr"
	"github.com/twmb/franz-go/pkg/kgo"
)

// Options configure the transport.
type Options struct {
	Brokers      []string // localhost:9092
	Group        string   // this service's consumer group ("orders-api")
	ClientID     string   // default Group
	CreateTopics *bool    // create the consumed topics and the dead-letter topic when missing; default true
	More         []kgo.Opt
}

const contentType = "content-type"

// Transport is the Kafka transport.
type Transport struct {
	o        Options
	producer *kgo.Client
	consumer *kgo.Client
	cancel   context.CancelFunc
	done     chan struct{}
}

// New creates the producer; nothing connects until the first call.
func New(o Options) (*Transport, error) {
	if o.ClientID == "" {
		o.ClientID = o.Group
	}
	p, err := kgo.NewClient(append([]kgo.Opt{kgo.SeedBrokers(o.Brokers...), kgo.ClientID(o.ClientID)}, o.More...)...)
	if err != nil {
		return nil, err
	}
	return &Transport{o: o, producer: p}, nil
}

func (*Transport) KeyedRouting() bool { return false }

func (t *Transport) Publish(ctx context.Context, m messaging.OutgoingMessage) error {
	if m.Keyed {
		return messaging.ErrKeyedNotSupported
	}
	return t.producer.ProduceSync(ctx, &kgo.Record{Topic: m.Name, Value: m.Body,
		Headers: []kgo.RecordHeader{{Key: contentType, Value: []byte(m.ContentType)}}}).FirstErr()
}

func (t *Transport) Start(ctx context.Context, bindings []messaging.Binding, deliver messaging.Delivery) error {
	if len(bindings) == 0 {
		return nil
	}
	dlq := t.o.Group + ".dlq"
	seen := map[string]bool{}
	var topics []string
	for _, b := range bindings {
		if b.Keyed {
			return messaging.ErrKeyedNotSupported
		}
		if !seen[b.Name] {
			seen[b.Name] = true
			topics = append(topics, b.Name)
		}
	}
	if t.o.CreateTopics == nil || *t.o.CreateTopics {
		admin := kadm.NewClient(t.producer)
		res, err := admin.CreateTopics(ctx, -1, -1, nil, append(topics, dlq)...)
		if err != nil {
			return err
		}
		for _, r := range res {
			if r.Err != nil && !errors.Is(r.Err, kerr.TopicAlreadyExists) {
				return fmt.Errorf("kafka: creating %s: %w", r.Topic, r.Err)
			}
		}
	}
	assigned := make(chan struct{})
	var once sync.Once
	c, err := kgo.NewClient(append([]kgo.Opt{
		kgo.SeedBrokers(t.o.Brokers...), kgo.ClientID(t.o.ClientID), kgo.ConsumerGroup(t.o.Group), kgo.ConsumeTopics(topics...),
		kgo.ConsumeResetOffset(kgo.NewOffset().AtStart()), kgo.DisableAutoCommit(),
		kgo.OnPartitionsAssigned(func(context.Context, *kgo.Client, map[string][]int32) { once.Do(func() { close(assigned) }) }),
	}, t.o.More...)...)
	if err != nil {
		return err
	}
	t.consumer = c
	run, cancel := context.WithCancel(context.Background())
	t.cancel, t.done = cancel, make(chan struct{})
	go func() {
		defer close(t.done)
		for {
			fetches := c.PollFetches(run)
			if run.Err() != nil {
				return
			}
			fetches.EachRecord(func(r *kgo.Record) {
				var ct string
				for _, h := range r.Headers {
					if h.Key == contentType {
						ct = string(h.Value)
					}
				}
				if err := deliver(context.Background(), ct, r.Value); err != nil {
					_ = t.producer.ProduceSync(run, &kgo.Record{Topic: dlq, Value: r.Value, Headers: []kgo.RecordHeader{
						{Key: contentType, Value: []byte(ct)}, {Key: "tars-dead-letter-topic", Value: []byte(r.Topic)}}}).FirstErr()
				}
			})
			_ = c.CommitUncommittedOffsets(run)
		}
	}()
	// Joining the group takes a moment; wait for partitions, so what is published next isn't missed.
	select {
	case <-assigned:
		return nil
	case <-time.After(30 * time.Second):
		return fmt.Errorf("kafka: the consumer group %s got no partitions in 30 s", t.o.Group)
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (t *Transport) Close() error {
	if t.cancel != nil {
		t.cancel()
		<-t.done
		t.consumer.Close()
	}
	t.producer.Close()
	return nil
}

// Check is a readiness check for the health package: fails while the brokers can't be reached.
func (t *Transport) Check(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return t.producer.Ping(ctx)
}
