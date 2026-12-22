// Package mongodb implements the data ports over MongoDB (go.mongodb.org/mongo-driver/v2): a unit of work on
// sessions and transactions, and the outbox and inbox in collections shaped like the Node package's.
package mongodb

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/data"
	"github.com/leonardopottmayer/tars/go/messaging"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

// DB is a database; it is the unit of work of its client (transactions need a replica set).
type DB struct {
	Client *mongo.Client
	DB     *mongo.Database
}

// Run runs work in a transaction, or in the session ctx already carries.
func (d DB) Run(ctx context.Context, work func(ctx context.Context) error) error {
	if mongo.SessionFromContext(ctx) != nil {
		return work(ctx)
	}
	s, err := d.Client.StartSession()
	if err != nil {
		return err
	}
	defer s.EndSession(ctx)
	_, err = s.WithTransaction(ctx, func(ctx context.Context) (any, error) { return nil, work(ctx) })
	return err
}

// Check is a readiness check for the health package.
func (d DB) Check(ctx context.Context) error {
	return d.DB.RunCommand(ctx, bson.D{{Key: "ping", Value: 1}}).Err()
}

const (
	pending    = 0
	dispatched = 1
	dead       = 2
)

type outboxHeaders struct {
	ContentType string `bson:"contentType"`
	RoutingKey  string `bson:"routingKey"`
	Keyed       bool   `bson:"keyed"`
}

type outboxDoc struct {
	ID            string        `bson:"_id"`
	EventID       string        `bson:"event_id"`
	EventType     string        `bson:"event_type"`
	EventVersion  int           `bson:"event_version"`
	Payload       string        `bson:"payload"`
	Headers       outboxHeaders `bson:"headers"`
	OccurredAt    time.Time     `bson:"occurred_at"`
	CreatedAt     time.Time     `bson:"created_at"`
	Status        int           `bson:"status"`
	Attempts      int           `bson:"attempts"`
	NextAttemptAt *time.Time    `bson:"next_attempt_at"`
	ProcessedAt   *time.Time    `bson:"processed_at"`
	Error         *string       `bson:"error"`
}

// Outbox is the outbox in tars_outbox_message (or Collection).
type Outbox struct {
	DB         DB
	Collection string
}

var _ data.OutboxStore = Outbox{}

func (o Outbox) coll() *mongo.Collection {
	if o.Collection == "" {
		return o.DB.DB.Collection("tars_outbox_message")
	}
	return o.DB.DB.Collection(o.Collection)
}

func (o Outbox) Add(ctx context.Context, m messaging.OutgoingMessage) error {
	if mongo.SessionFromContext(ctx) == nil {
		return errors.New("mongodb: no open transaction: add to the outbox inside DB.Run")
	}
	now := time.Now().UTC()
	id, _ := uuid.NewV7()
	_, err := o.coll().InsertOne(ctx, outboxDoc{ID: id.String(), EventID: m.EventID, EventType: m.Name, EventVersion: m.Version,
		Payload: string(m.Body), Headers: outboxHeaders{m.ContentType, m.RoutingKey, m.Keyed}, OccurredAt: m.OccurredAt,
		CreatedAt: now, Status: pending, NextAttemptAt: &now})
	return err
}

// Lease claims messages one by one; each claim is atomic per document, so it needs no transaction.
// ponytail: one round trip per message; batch with a claim token if the outbox gets busy.
func (o Outbox) Lease(ctx context.Context, now, until time.Time, batch int) ([]data.LeasedMessage, error) {
	var out []data.LeasedMessage
	opts := options.FindOneAndUpdate().SetSort(bson.D{{Key: "next_attempt_at", Value: 1}, {Key: "_id", Value: 1}})
	for len(out) < batch {
		var d outboxDoc
		err := o.coll().FindOneAndUpdate(ctx, bson.M{"status": pending, "next_attempt_at": bson.M{"$lte": now}},
			bson.M{"$set": bson.M{"next_attempt_at": until}}, opts).Decode(&d)
		if errors.Is(err, mongo.ErrNoDocuments) {
			break
		}
		if err != nil {
			return out, err
		}
		out = append(out, data.LeasedMessage{ID: d.ID, Attempts: d.Attempts, Message: messaging.OutgoingMessage{
			EventID: d.EventID, Name: d.EventType, Version: d.EventVersion, OccurredAt: d.OccurredAt.UTC(), Keyed: d.Headers.Keyed,
			RoutingKey: d.Headers.RoutingKey, ContentType: d.Headers.ContentType, Body: []byte(d.Payload)}})
	}
	return out, nil
}

func (o Outbox) Dispatched(ctx context.Context, id string, now time.Time) error {
	_, err := o.coll().UpdateByID(ctx, id, bson.M{"$set": bson.M{"status": dispatched, "processed_at": now, "next_attempt_at": nil, "error": nil}})
	return err
}

func (o Outbox) Failed(ctx context.Context, id string, attempts int, reason string, next *time.Time) error {
	status := dead
	if next != nil {
		status = pending
	}
	_, err := o.coll().UpdateByID(ctx, id, bson.M{"$set": bson.M{"status": status, "attempts": attempts, "error": reason, "next_attempt_at": next}})
	return err
}

func (o Outbox) Purge(ctx context.Context, before time.Time, batch int) (int, error) {
	cur, err := o.coll().Find(ctx, bson.M{"status": dispatched, "processed_at": bson.M{"$lt": before}},
		options.Find().SetProjection(bson.M{"_id": 1}).SetLimit(int64(batch)))
	if err != nil {
		return 0, err
	}
	var docs []struct {
		ID string `bson:"_id"`
	}
	if err := cur.All(ctx, &docs); err != nil || len(docs) == 0 {
		return 0, err
	}
	ids := make([]string, len(docs))
	for i, d := range docs {
		ids[i] = d.ID
	}
	_, err = o.coll().DeleteMany(ctx, bson.M{"_id": bson.M{"$in": ids}})
	return len(ids), err
}

// CreateIndexes creates the outbox's indexes: a unique event_id and the relay's due index.
func (o Outbox) CreateIndexes(ctx context.Context) error {
	_, err := o.coll().Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "event_id", Value: 1}}, Options: options.Index().SetName("ux_tars_outbox_message_event_id").SetUnique(true)},
		{Keys: bson.D{{Key: "next_attempt_at", Value: 1}, {Key: "_id", Value: 1}},
			Options: options.Index().SetName("ix_tars_outbox_message_due").SetPartialFilterExpression(bson.M{"status": pending})},
	})
	return err
}

// Inbox is the inbox in tars_inbox_message (or Collection).
type Inbox struct {
	DB         DB
	Collection string
}

var _ data.InboxStore = Inbox{}

func (i Inbox) Claim(ctx context.Context, consumer, eventID, eventType string, now time.Time) (bool, error) {
	if mongo.SessionFromContext(ctx) == nil {
		return false, errors.New("mongodb: no open transaction: claim inside DB.Run")
	}
	name := i.Collection
	if name == "" {
		name = "tars_inbox_message"
	}
	c := i.DB.DB.Collection(name)
	id := bson.D{{Key: "consumer", Value: consumer}, {Key: "event_id", Value: eventID}}
	err := c.FindOne(ctx, bson.M{"_id": id}).Err()
	if err == nil {
		return false, nil
	}
	if !errors.Is(err, mongo.ErrNoDocuments) {
		return false, err
	}
	// A concurrent delivery of the same event conflicts here, rolls back, and is skipped on retry.
	_, err = c.InsertOne(ctx, bson.M{"_id": id, "event_type": eventType, "processed_at": now})
	return err == nil, err
}
