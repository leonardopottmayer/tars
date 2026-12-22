package realtime

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/core"
)

// Connection is one open client connection; tenant and user are fixed for its life.
type Connection struct {
	ID, Tenant, User string

	mu     sync.Mutex
	groups map[string]bool
	send   func(Message)
}

// Join adds the connection to a group (a non-empty name).
func (c *Connection) Join(group string) {
	if group == "" {
		panic("realtime: a group name is a non-empty string")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.groups[group] = true
}

// Leave removes it from a group.
func (c *Connection) Leave(group string) { c.mu.Lock(); defer c.mu.Unlock(); delete(c.groups, group) }

// InGroup reports membership.
func (c *Connection) InGroup(group string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.groups[group]
}

// Matches reports whether a target reaches the connection: every field it sets must match.
func (t Target) Matches(c *Connection) bool {
	return (t.Tenant == "" || t.Tenant == c.Tenant) && (t.User == "" || t.User == c.User) &&
		(t.Group == "" || c.InGroup(t.Group)) && (t.Connection == "" || t.Connection == c.ID)
}

// Backplane carries every published message to every instance, its own included.
type Backplane interface {
	Publish(ctx context.Context, e Envelope) error
	// Subscribe delivers every envelope to deliver until ctx ends.
	Subscribe(ctx context.Context, deliver func(Envelope)) error
}

// MemoryBackplane is a single instance's.
type MemoryBackplane struct {
	mu      sync.Mutex
	deliver []func(Envelope)
}

func (b *MemoryBackplane) Publish(_ context.Context, e Envelope) error {
	b.mu.Lock()
	subscribers := slices.Clone(b.deliver)
	b.mu.Unlock()
	for _, d := range subscribers {
		d(e)
	}
	return nil
}

func (b *MemoryBackplane) Subscribe(_ context.Context, deliver func(Envelope)) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.deliver = append(b.deliver, deliver)
	return nil
}

// ReplayStore keeps the recent messages an instance delivered.
type ReplayStore interface {
	Add(e Envelope)
	// After is what was kept after lastEventID (found false when it isn't kept) and the newest id kept.
	After(lastEventID string) (messages []Envelope, found bool, newestID string)
}

// MemoryReplay keeps the last Capacity messages (default 1000), at most Window old (default 5 minutes).
type MemoryReplay struct {
	Capacity int
	Window   time.Duration
	Now      func() time.Time

	mu   sync.Mutex
	kept []kept
}

type kept struct {
	e  Envelope
	at time.Time
}

func (s *MemoryReplay) trim() {
	capacity, window, now := s.Capacity, s.Window, time.Now()
	if capacity == 0 {
		capacity = 1000
	}
	if window == 0 {
		window = 5 * time.Minute
	}
	if s.Now != nil {
		now = s.Now()
	}
	for len(s.kept) > 0 && (len(s.kept) > capacity || s.kept[0].at.Before(now.Add(-window))) {
		s.kept = s.kept[1:]
	}
}

func (s *MemoryReplay) Add(e Envelope) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	s.kept = append(s.kept, kept{e, now})
	s.trim()
}

func (s *MemoryReplay) After(lastEventID string) ([]Envelope, bool, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.trim()
	newest := ""
	if len(s.kept) > 0 {
		newest = s.kept[len(s.kept)-1].e.Message.ID
	}
	for i := len(s.kept) - 1; i >= 0; i-- {
		if s.kept[i].e.Message.ID == lastEventID {
			out := make([]Envelope, 0, len(s.kept)-i-1)
			for _, k := range s.kept[i+1:] {
				out = append(out, k.e)
			}
			return out, true, newest
		}
	}
	return nil, false, newest
}

// Handler handles a client request; what it returns is the tars.ack's data.
type Handler func(ctx context.Context, r Request, c *Connection) (any, error)

// Hub holds this instance's connections.
type Hub struct {
	Backplane Backplane
	Replay    ReplayStore
	Handlers  map[string]Handler
	Heartbeat time.Duration // default 15 s
	Retry     time.Duration // default 3 s
	// MaxMessageBytes is the WebSocket message limit (default 64 KiB); MaxQueued the messages a connection may fall
	// behind (default 256) before it is closed to reconnect and replay.
	MaxMessageBytes int64
	MaxQueued       int
	AllowAnonymous  bool
	Logger          *slog.Logger
	Now             func() time.Time

	once        sync.Once
	mu          sync.Mutex
	connections map[string]*Connection
	err         error
}

func (h *Hub) init() error {
	h.once.Do(func() {
		if h.Backplane == nil {
			h.Backplane = &MemoryBackplane{}
		}
		if h.Replay == nil {
			h.Replay = &MemoryReplay{}
		}
		if h.Heartbeat == 0 {
			h.Heartbeat = 15 * time.Second
		}
		if h.Retry == 0 {
			h.Retry = 3 * time.Second
		}
		if h.MaxMessageBytes == 0 {
			h.MaxMessageBytes = 64 * 1024
		}
		if h.MaxQueued == 0 {
			h.MaxQueued = 256
		}
		if h.Logger == nil {
			h.Logger = slog.Default()
		}
		if h.Now == nil {
			h.Now = time.Now
		}
		h.connections = map[string]*Connection{}
		for t := range h.Handlers {
			if !IsValidType(t) || IsReserved(t) {
				h.err = fmt.Errorf("realtime: %q can't be handled: a message name is lowercase segments joined by dots, and the tars area is reserved", t)
				return
			}
		}
		h.err = h.Backplane.Subscribe(context.Background(), h.Deliver)
	})
	return h.err
}

// Start checks the handlers and subscribes to the backplane; Publish and the endpoints call it too.
func (h *Hub) Start() error { return h.init() }

// Publish sends a message to a target through the backplane; version defaults to 1.
func (h *Hub) Publish(ctx context.Context, target Target, typ string, data any, version int) (Message, error) {
	if err := h.init(); err != nil {
		return Message{}, err
	}
	if !IsValidType(typ) {
		return Message{}, fmt.Errorf("realtime: %q is not a message name (spec/events.md)", typ)
	}
	if version == 0 {
		version = 1
	}
	m := Message{ID: uuid.NewString(), Type: typ, Version: version, Timestamp: Timestamp(h.Now()), Data: marshal(data)}
	return m, h.Backplane.Publish(ctx, Envelope{target, m})
}

// Deliver hands an envelope from the backplane to the matching local connections, and keeps it for replay.
func (h *Hub) Deliver(e Envelope) {
	_ = h.init()
	h.Replay.Add(e)
	h.mu.Lock()
	matching := []*Connection{}
	for _, c := range h.connections {
		if e.Target.Matches(c) {
			matching = append(matching, c)
		}
	}
	h.mu.Unlock()
	for _, c := range matching {
		c.send(e.Message)
	}
}

// Connect registers a connection; close removes it.
func (h *Hub) Connect(tenant, user string, send func(Message)) (c *Connection, close func()) {
	_ = h.init()
	c = &Connection{ID: uuid.NewString(), Tenant: tenant, User: user, groups: map[string]bool{}, send: send}
	h.mu.Lock()
	h.connections[c.ID] = c
	h.mu.Unlock()
	return c, func() { h.mu.Lock(); delete(h.connections, c.ID); h.mu.Unlock() }
}

// ReplayFor is what a reconnecting connection is sent: the kept messages after lastEventID it matches, or reset with
// the newest kept id.
func (h *Hub) ReplayFor(c *Connection, lastEventID string) (messages []Message, reset bool, newestID string) {
	_ = h.init()
	kept, found, newest := h.Replay.After(lastEventID)
	if !found {
		return nil, true, newest
	}
	for _, e := range kept {
		if e.Target.Matches(c) {
			messages = append(messages, e.Message)
		}
	}
	return messages, false, ""
}

// Handle runs a client's text frame and returns the reply frame, or nil.
func (h *Hub) Handle(ctx context.Context, text []byte, c *Connection) []byte {
	_ = h.init()
	r, err := ParseRequest(text)
	if err != nil {
		return ErrorFrame(nil, core.ProblemFor(err, core.ProblemOptions{}))
	}
	handler := h.Handlers[r.Type]
	if handler == nil || IsReserved(r.Type) {
		return ErrorFrame(r.ID, core.ProblemFor(&core.Error{Type: core.NotFound, Code: CodeUnknownMessage, Detail: "The message type is not handled."}, core.ProblemOptions{}))
	}
	result, err := handler(ctx, r, c)
	if err != nil {
		if _, ok := core.AsError(err); !ok {
			h.Logger.ErrorContext(ctx, "the realtime handler failed", "type", r.Type, "error", err)
		}
		return ErrorFrame(r.ID, core.ProblemFor(err, core.ProblemOptions{}))
	}
	if r.ID == nil {
		return nil
	}
	return AckFrame(*r.ID, result)
}

// queue is a connection's outbound buffer: full means the client fell behind.
type queue struct {
	ch     chan Message
	full   chan struct{}
	closed sync.Once
}

func newQueue(n int) *queue { return &queue{ch: make(chan Message, n), full: make(chan struct{})} }

func (q *queue) send(m Message) {
	select {
	case q.ch <- m:
	default:
		q.closed.Do(func() { close(q.full) })
	}
}
