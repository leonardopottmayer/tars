// Package data holds the database-neutral pieces: the unit of work, the transactional outbox and its relay, and the
// inbox, as ports. data/sql implements them over database/sql with the tables .NET and Node share; data/mongodb over
// MongoDB.
package data

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/leonardopottmayer/tars/go/messaging"
)

// UnitOfWork runs work in a transaction: committed when work returns nil, rolled back when it returns an error or
// panics. Inside another Run of the same unit of work, work joins that transaction (the ctx carries it).
type UnitOfWork interface {
	Run(ctx context.Context, work func(ctx context.Context) error) error
}

// LeasedMessage is a message the relay claimed for delivery.
type LeasedMessage struct {
	ID       string // the outbox row id
	Attempts int    // failed deliveries so far
	Message  messaging.OutgoingMessage
}

// OutboxStore is where the outbox lives: in the same database as the state the events describe.
type OutboxStore interface {
	// Add writes m in the open transaction of ctx.
	Add(ctx context.Context, m messaging.OutgoingMessage) error
	// Lease claims up to batch due messages, oldest first, hidden from other relays until until.
	Lease(ctx context.Context, now, until time.Time, batch int) ([]LeasedMessage, error)
	Dispatched(ctx context.Context, id string, now time.Time) error
	// Failed records a failed delivery: next is the next try, or nil when the message is dead.
	Failed(ctx context.Context, id string, attempts int, reason string, next *time.Time) error
	// Purge deletes up to batch messages dispatched before before, and says how many.
	Purge(ctx context.Context, before time.Time, batch int) (int, error)
}

// Outbox is a messaging.Publisher that writes to the outbox in the transaction of the state change, so the event is
// sent if and only if the change commits. Give it to messaging.Options.Publisher.
type Outbox struct {
	Store      OutboxStore
	UnitOfWork UnitOfWork // a publish outside a Run gets a transaction of its own
}

func (o Outbox) Publish(ctx context.Context, m messaging.OutgoingMessage) error {
	return o.UnitOfWork.Run(ctx, func(ctx context.Context) error { return o.Store.Add(ctx, m) })
}

// RelayOptions configure a Relay; zero values take the defaults.
type RelayOptions struct {
	Store           OutboxStore
	Transport       messaging.Publisher             // the broker
	PollingInterval time.Duration                   // when a pass found less than a batch; default 5 s
	BatchSize       int                             // default 100
	MaxAttempts     int                             // deliveries before a message is dead; default 8
	Lease           time.Duration                   // how long a claimed message stays hidden; default 5 min
	Backoff         func(attempt int) time.Duration // default 2^n s, at most 5 min
	Retention       time.Duration                   // dispatched messages kept; default 7 days, <0 keeps them
	PurgeInterval   time.Duration                   // default 1 h
	PurgeBatchSize  int                             // default 500
	Logger          *slog.Logger
}

// Relay delivers the outbox to the broker. Any number of instances can run: each claims different messages.
type Relay struct {
	o         RelayOptions
	lastPurge time.Time
	stop      context.CancelFunc
	wg        sync.WaitGroup
}

// NewRelay is a relay over o.
func NewRelay(o RelayOptions) *Relay {
	if o.PollingInterval == 0 {
		o.PollingInterval = 5 * time.Second
	}
	if o.BatchSize == 0 {
		o.BatchSize = 100
	}
	if o.MaxAttempts == 0 {
		o.MaxAttempts = 8
	}
	if o.Lease == 0 {
		o.Lease = 5 * time.Minute
	}
	if o.Backoff == nil {
		o.Backoff = func(n int) time.Duration { return min(5*time.Minute, time.Duration(1<<min(n, 9))*time.Second) }
	}
	if o.Retention == 0 {
		o.Retention = 7 * 24 * time.Hour
	}
	if o.PurgeInterval == 0 {
		o.PurgeInterval = time.Hour
	}
	if o.PurgeBatchSize == 0 {
		o.PurgeBatchSize = 500
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	return &Relay{o: o}
}

// DrainOnce claims a batch, delivers it and records the outcomes; it returns how many were dispatched.
func (r *Relay) DrainOnce(ctx context.Context) (int, error) {
	now := time.Now().UTC()
	leased, err := r.o.Store.Lease(ctx, now, now.Add(r.o.Lease), r.o.BatchSize)
	if err != nil {
		return 0, err
	}
	sent := 0
	var errs []error
	for _, l := range leased {
		if err := r.o.Transport.Publish(ctx, l.Message); err != nil {
			r.o.Logger.ErrorContext(ctx, "outbox delivery failed", "event", l.Message.Name, "id", l.Message.EventID, "error", err)
			attempt := l.Attempts + 1
			var next *time.Time
			if attempt < r.o.MaxAttempts {
				t := time.Now().UTC().Add(r.o.Backoff(attempt))
				next = &t
			}
			reason := err.Error()
			if len(reason) > 2000 {
				reason = reason[:2000]
			}
			errs = append(errs, r.o.Store.Failed(ctx, l.ID, attempt, reason, next))
			continue
		}
		errs = append(errs, r.o.Store.Dispatched(ctx, l.ID, time.Now().UTC()))
		sent++
	}
	return sent, errors.Join(errs...)
}

// PurgeOnce deletes one batch of dispatched messages past retention.
func (r *Relay) PurgeOnce(ctx context.Context) (int, error) {
	if r.o.Retention < 0 {
		return 0, nil
	}
	return r.o.Store.Purge(ctx, time.Now().UTC().Add(-r.o.Retention), r.o.PurgeBatchSize)
}

// Start polls in the background until Stop.
func (r *Relay) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	r.stop = cancel
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		for {
			full := false
			n, err := r.DrainOnce(ctx)
			if err != nil && ctx.Err() == nil {
				r.o.Logger.Error("outbox pass failed", "error", err)
			}
			full = n >= r.o.BatchSize
			if time.Since(r.lastPurge) >= r.o.PurgeInterval {
				r.lastPurge = time.Now()
				if _, err := r.PurgeOnce(ctx); err != nil && ctx.Err() == nil {
					r.o.Logger.Error("outbox purge failed", "error", err)
				}
			}
			wait := r.o.PollingInterval
			if full {
				wait = 0
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
		}
	}()
}

// Stop stops polling and waits for the pass in flight.
func (r *Relay) Stop() {
	if r.stop != nil {
		r.stop()
		r.wg.Wait()
	}
}

// InboxStore records the events a consumer processed, in the same database as its own changes.
type InboxStore interface {
	// Claim records, in the open transaction of ctx, that consumer processed the event; false when it already had.
	Claim(ctx context.Context, consumer, eventID, eventType string, now time.Time) (bool, error)
}

// WithInbox wraps h so each event is processed once per consumer, though the broker delivers at least once: the
// handler's changes and the inbox record commit together, and a redelivery finds the record and is skipped.
// consumer is one stable name per handler, such as billing.charge-order.
func WithInbox[T any](uow UnitOfWork, inbox InboxStore, consumer string, h messaging.Handler[T]) messaging.Handler[T] {
	return func(ctx context.Context, data T, e messaging.Envelope) error {
		return uow.Run(ctx, func(ctx context.Context) error {
			fresh, err := inbox.Claim(ctx, consumer, e.ID, e.Name, time.Now().UTC())
			if err != nil {
				return fmt.Errorf("inbox: %w", err)
			}
			if !fresh {
				return nil
			}
			return h(ctx, data, e)
		})
	}
}
