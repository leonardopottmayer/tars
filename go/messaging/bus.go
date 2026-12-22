package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/requestcontext"
)

// OutgoingMessage is what a transport puts on the broker.
type OutgoingMessage struct {
	EventID     string // unique per event: an outbox or a broker can deduplicate by it
	Name        string // the exchange (RabbitMQ) or topic (Kafka)
	Version     int
	OccurredAt  time.Time
	Keyed       bool
	RoutingKey  string
	ContentType string
	Body        []byte
}

// Binding is what a service consumes: an event and, for a keyed one, the full routing key pattern ("" for all).
type Binding struct {
	Name    string
	Keyed   bool
	Pattern string
}

// Delivery is one message from the broker; returning an error means every retry failed (dead-letter it).
type Delivery func(ctx context.Context, contentType string, body []byte) error

// Transport is a broker, seen from the bus.
type Transport interface {
	// KeyedRouting says whether the broker filters by routing key; one that doesn't (Kafka) refuses keyed events.
	KeyedRouting() bool
	Publish(ctx context.Context, m OutgoingMessage) error
	Start(ctx context.Context, bindings []Binding, deliver Delivery) error
	Close() error
}

// Publisher sends an already serialized message: the transport itself, or an outbox that stores it in the
// caller's transaction (the data package).
type Publisher interface {
	Publish(ctx context.Context, m OutgoingMessage) error
}

// Options configure a Bus.
type Options struct {
	Transport Transport
	// Publisher, when set, receives what Publish writes instead of the transport (an outbox).
	Publisher  Publisher
	Source     string        // {application}/{area} of what this service publishes: "pandora/orders"
	Format     Format        // default: TarsFormat
	Formats    []Format      // what consumers read; default TarsFormat and CloudEventsFormat
	Retries    int           // attempts after the first before dead-lettering; default 3, -1 for none
	RetryDelay time.Duration // before the first retry, doubled each time; default 200 ms
	Logger     *slog.Logger
}

type subscription struct {
	def     Definition
	pattern string
	handle  func(ctx context.Context, e Envelope) error
}

// Bus publishes events in the configured format with the current correlation id and tenant, and runs each handler
// inside the event's context and as its tenant, retrying with backoff and dead-lettering what still fails.
type Bus struct {
	o       Options
	readers map[string]Format
	mu      sync.Mutex
	subs    []subscription
	started bool
}

// NewBus is a bus over o.Transport.
func NewBus(o Options) *Bus {
	if o.Format == nil {
		o.Format = TarsFormat
	}
	if len(o.Formats) == 0 {
		o.Formats = []Format{TarsFormat, CloudEventsFormat}
	}
	if o.Retries == 0 {
		o.Retries = 3
	} else if o.Retries < 0 {
		o.Retries = 0
	}
	if o.RetryDelay == 0 {
		o.RetryDelay = 200 * time.Millisecond
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	if o.Publisher == nil {
		o.Publisher = o.Transport
	}
	b := &Bus{o: o, readers: map[string]Format{}}
	for _, f := range o.Formats {
		b.readers[f.ContentType()] = f
	}
	return b
}

// PublishOptions are per-publication settings.
type PublishOptions struct {
	Key       *string           // the routing suffix of a keyed event
	TenantKey string            // default: the current tenant
	Headers   map[string]string // more headers
}

// Key is a convenience for PublishOptions.Key.
func Key(suffix string) *string { return &suffix }

// Message builds the outgoing message of an event without sending it (the outbox writes it).
func (b *Bus) Message(ctx context.Context, d Definition, payload any, o PublishOptions) (OutgoingMessage, error) {
	if d.Keyed != (o.Key != nil) {
		if d.Keyed {
			return OutgoingMessage{}, fmt.Errorf("messaging: %s is keyed: publish it with a key", d.Name)
		}
		return OutgoingMessage{}, fmt.Errorf("messaging: %s is broadcast: it takes no key", d.Name)
	}
	if d.Keyed && b.o.Transport != nil && !b.o.Transport.KeyedRouting() {
		return OutgoingMessage{}, fmt.Errorf("%w: %s", ErrKeyedNotSupported, d.Name)
	}
	rk, err := RoutingKey(d.Name, o.Key)
	if err != nil {
		return OutgoingMessage{}, err
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return OutgoingMessage{}, err
	}
	tenant := o.TenantKey
	if tenant == "" {
		tenant = multitenancy.KeyOf(ctx)
	}
	id, _ := uuid.NewV7()
	e := Envelope{ID: id.String(), Name: d.Name, Version: d.Version, OccurredAt: time.Now().UTC(), Source: b.o.Source,
		CorrelationID: requestcontext.CorrelationID(ctx), TenantKey: tenant, RoutingKey: rk, Headers: cloneHeaders(o.Headers), Data: raw}
	f := d.Format
	if f == nil {
		f = b.o.Format
	}
	body, err := f.Write(e)
	if err != nil {
		return OutgoingMessage{}, err
	}
	return OutgoingMessage{EventID: e.ID, Name: d.Name, Version: d.Version, OccurredAt: e.OccurredAt, Keyed: d.Keyed,
		RoutingKey: rk, ContentType: f.ContentType(), Body: body}, nil
}

// Publish sends an event with data as its payload.
func Publish[T any](ctx context.Context, b *Bus, e Event[T], data T, o PublishOptions) error {
	m, err := b.Message(ctx, e.Definition, data, o)
	if err != nil {
		return err
	}
	return b.o.Publisher.Publish(ctx, m)
}

// Handler handles one event; the payload is decoded as T. A T with a Validate() error method is validated first.
type Handler[T any] func(ctx context.Context, data T, e Envelope) error

// Subscribe adds a handler. pattern, for a keyed event, is relative to its name ("agenda.#"); "" takes every key.
// Subscribe before Start.
func Subscribe[T any](b *Bus, e Event[T], pattern string, h Handler[T]) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.started {
		return errors.New("messaging: subscribe before Start")
	}
	if pattern != "" && !e.Keyed {
		return fmt.Errorf("messaging: %s is broadcast: it takes no pattern", e.Name)
	}
	full := ""
	if pattern != "" {
		full = e.Name + "." + strings.Trim(strings.TrimSpace(pattern), ".")
	}
	b.subs = append(b.subs, subscription{def: e.Definition, pattern: full, handle: func(ctx context.Context, env Envelope) error {
		var data T
		if err := json.Unmarshal(env.Data, &data); err != nil {
			return fmt.Errorf("messaging: invalid %s: %w", env.Name, err)
		}
		if v, ok := any(data).(interface{ Validate() error }); ok {
			if err := v.Validate(); err != nil {
				return fmt.Errorf("messaging: invalid %s: %w", env.Name, err)
			}
		}
		return h(ctx, data, env)
	}})
	return nil
}

// Start binds the subscriptions on the transport and starts consuming.
func (b *Bus) Start(ctx context.Context) error {
	b.mu.Lock()
	b.started = true
	subs := b.subs
	b.mu.Unlock()
	seen := map[string]bool{}
	var bindings []Binding
	for _, s := range subs {
		if s.def.Keyed && !b.o.Transport.KeyedRouting() {
			return fmt.Errorf("%w: %s is keyed", ErrKeyedNotSupported, s.def.Name)
		}
		k := s.def.Name + "|" + s.pattern
		if !seen[k] {
			seen[k] = true
			bindings = append(bindings, Binding{Name: s.def.Name, Keyed: s.def.Keyed, Pattern: s.pattern})
		}
	}
	return b.o.Transport.Start(ctx, bindings, b.deliver)
}

// Close closes the transport.
func (b *Bus) Close() error { return b.o.Transport.Close() }

func (b *Bus) deliver(ctx context.Context, contentType string, body []byte) error {
	mediaType, _, _ := mime.ParseMediaType(contentType)
	f, ok := b.readers[mediaType]
	if !ok {
		err := fmt.Errorf("messaging: no format reads %q", contentType)
		b.o.Logger.ErrorContext(ctx, "event dead-lettered", "error", err)
		return err
	}
	e, err := f.Read(body)
	if err != nil {
		b.o.Logger.ErrorContext(ctx, "event dead-lettered", "error", err)
		return err
	}
	ctx = requestcontext.With(ctx, requestcontext.FromHeaders(ctx, func(name string) string {
		if name == requestcontext.CorrelationHeader {
			return e.CorrelationID
		}
		return ""
	}))
	var tenant *multitenancy.Tenant
	if e.TenantKey != "" {
		tenant = &multitenancy.Tenant{Key: e.TenantKey, Code: e.TenantKey}
	}
	ctx = multitenancy.With(ctx, tenant)
	var errs []error
	for _, s := range b.subs {
		if s.def.Name != e.Name || (s.pattern != "" && !MatchesTopic(s.pattern, e.RoutingKey)) {
			continue
		}
		if err := b.handle(ctx, s, e); err != nil {
			errs = append(errs, err)
		}
	}
	if err := errors.Join(errs...); err != nil {
		b.o.Logger.ErrorContext(ctx, "event dead-lettered", "event", e.Name, "id", e.ID, "error", err)
		return err
	}
	return nil
}

func (b *Bus) handle(ctx context.Context, s subscription, e Envelope) error {
	for attempt := 0; ; attempt++ {
		err := s.handle(ctx, e)
		if err == nil || attempt >= b.o.Retries {
			return err
		}
		select {
		case <-time.After(b.o.RetryDelay << attempt):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// MemoryTransport delivers inside the process, for tests and modules of one process: publishing delivers to the
// matching subscriptions at once, and what fails for good lands in DeadLetters.
type MemoryTransport struct {
	mu          sync.Mutex
	bindings    []Binding
	deliver     Delivery
	DeadLetters []OutgoingMessage
}

func (*MemoryTransport) KeyedRouting() bool { return true }

func (t *MemoryTransport) Publish(_ context.Context, m OutgoingMessage) error {
	t.mu.Lock()
	deliver, wanted := t.deliver, false
	for _, b := range t.bindings {
		wanted = wanted || (b.Name == m.Name && (b.Pattern == "" || MatchesTopic(b.Pattern, m.RoutingKey)))
	}
	t.mu.Unlock()
	if !wanted || deliver == nil {
		return nil
	}
	if err := deliver(context.Background(), m.ContentType, m.Body); err != nil { // a consumer starts from the event alone
		t.mu.Lock()
		t.DeadLetters = append(t.DeadLetters, m)
		t.mu.Unlock()
	}
	return nil
}

func (t *MemoryTransport) Start(_ context.Context, bindings []Binding, deliver Delivery) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.bindings, t.deliver = bindings, deliver
	return nil
}

func (t *MemoryTransport) Close() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.deliver = nil
	return nil
}
