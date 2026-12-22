package sqldb

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/data"
	"github.com/leonardopottmayer/tars/go/messaging"
)

const (
	pending    = 0
	dispatched = 1
	dead       = 2
)

// Outbox is the outbox in tars_outbox_message (or Table).
type Outbox struct {
	DB    *DB
	Table string
}

var _ data.OutboxStore = Outbox{}

func (o Outbox) table() string {
	if o.Table == "" {
		return "tars_outbox_message"
	}
	return o.Table
}

// The routing information the relay needs, in the headers column, as Node writes it.
type outboxHeaders struct {
	ContentType string `json:"contentType"`
	RoutingKey  string `json:"routingKey"`
	Keyed       bool   `json:"keyed"`
}

// Add writes m in the transaction of ctx; it fails outside one, since the point is to commit with the state change.
func (o Outbox) Add(ctx context.Context, m messaging.OutgoingMessage) error {
	if o.DB.Tx(ctx) == nil {
		return errors.New("sqldb: no open transaction: add to the outbox inside DB.Run")
	}
	d := o.DB.Dialect
	now := d.Time(time.Now())
	h, _ := json.Marshal(outboxHeaders{m.ContentType, m.RoutingKey, m.Keyed})
	id, _ := uuid.NewV7()
	_, err := o.DB.On(ctx).Exec(ctx, fmt.Sprintf(`INSERT INTO %s (id, event_id, event_type, event_version, payload, headers, occurred_at, created_at, status, attempts, next_attempt_at) VALUES (%s, %s, ?, ?, ?, ?, ?, ?, %d, 0, ?)`,
		o.table(), d.UUID, d.UUID, pending), id.String(), m.EventID, m.Name, m.Version, string(m.Body), string(h), d.Time(m.OccurredAt), now, now)
	return err
}

func (o Outbox) Lease(ctx context.Context, now, until time.Time, batch int) ([]data.LeasedMessage, error) {
	d := o.DB.Dialect
	cols := d.Text("id") + ", attempts, " + d.Text("event_id") + ", event_type, event_version, payload, headers, occurred_at"
	var out []data.LeasedMessage
	err := o.DB.Run(ctx, func(ctx context.Context) error {
		q := Query{Columns: cols, Table: o.table(), Where: fmt.Sprintf("status = %d AND next_attempt_at <= ?", pending), Order: "next_attempt_at, id", Limit: batch, Lock: true}
		ex := o.DB.On(ctx)
		var (
			msgs []data.LeasedMessage
			err  error
		)
		if d.Claim != nil {
			q.Columns = "id, attempts, event_id, event_type, event_version, payload, headers, occurred_at"
			msgs, err = scanLeased(ex.Query(ctx, d.Claim(q, "next_attempt_at = ?"), d.Time(now), d.Time(until)))
			out = msgs
			return err
		}
		msgs, err = scanLeased(ex.Query(ctx, d.Select(q), d.Time(now)))
		if err != nil || len(msgs) == 0 {
			return err
		}
		ids := make([]any, 0, len(msgs)+1)
		ids = append(ids, d.Time(until))
		for _, m := range msgs {
			ids = append(ids, m.ID)
		}
		_, err = ex.Exec(ctx, fmt.Sprintf("UPDATE %s SET next_attempt_at = ? WHERE id IN (%s)", o.table(), inList(d, len(msgs))), ids...)
		out = msgs
		return err
	})
	return out, err
}

func inList(d Dialect, n int) string {
	return strings.TrimSuffix(strings.Repeat(d.UUID+", ", n), ", ")
}

type rows interface {
	Next() bool
	Scan(...any) error
	Close() error
	Err() error
}

func scanLeased[R rows](r R, err error) ([]data.LeasedMessage, error) {
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var out []data.LeasedMessage
	for r.Next() {
		var (
			l                data.LeasedMessage
			payload, headers string
			occurred         any
		)
		if err := r.Scan(&l.ID, &l.Attempts, &l.Message.EventID, &l.Message.Name, &l.Message.Version, &payload, &headers, &occurred); err != nil {
			return nil, err
		}
		var h outboxHeaders
		if err := json.Unmarshal([]byte(headers), &h); err != nil {
			return nil, fmt.Errorf("sqldb: outbox row %s: headers: %w", l.ID, err)
		}
		t, err := ScanTime(occurred)
		if err != nil {
			return nil, err
		}
		l.ID, l.Message.EventID = strings.ToLower(l.ID), strings.ToLower(l.Message.EventID)
		l.Message.Body, l.Message.OccurredAt = []byte(payload), t
		l.Message.ContentType, l.Message.RoutingKey, l.Message.Keyed = h.ContentType, h.RoutingKey, h.Keyed
		out = append(out, l)
	}
	return out, r.Err()
}

// ScanTime reads a time column: a time.Time, or the text SQLite and MySQL answer.
func ScanTime(v any) (time.Time, error) {
	switch t := v.(type) {
	case time.Time:
		return t.UTC(), nil
	case string:
		return parseTime(t)
	case []byte:
		return parseTime(string(t))
	}
	return time.Time{}, fmt.Errorf("sqldb: unexpected time value %T", v)
}

func (o Outbox) Dispatched(ctx context.Context, id string, now time.Time) error {
	d := o.DB.Dialect
	_, err := o.DB.On(ctx).Exec(ctx, fmt.Sprintf("UPDATE %s SET status = %d, processed_at = ?, next_attempt_at = NULL, error = NULL WHERE id = %s", o.table(), dispatched, d.UUID), d.Time(now), id)
	return err
}

func (o Outbox) Failed(ctx context.Context, id string, attempts int, reason string, next *time.Time) error {
	d := o.DB.Dialect
	status, at := dead, any(nil)
	if next != nil {
		status, at = pending, d.Time(*next)
	}
	_, err := o.DB.On(ctx).Exec(ctx, fmt.Sprintf("UPDATE %s SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = %s", o.table(), d.UUID), status, attempts, reason, at, id)
	return err
}

func (o Outbox) Purge(ctx context.Context, before time.Time, batch int) (int, error) {
	d := o.DB.Dialect
	n := 0
	err := o.DB.Run(ctx, func(ctx context.Context) error {
		ex := o.DB.On(ctx)
		r, err := ex.Query(ctx, d.Select(Query{Columns: d.Text("id"), Table: o.table(), Where: fmt.Sprintf("status = %d AND processed_at < ?", dispatched), Order: "processed_at", Limit: batch}), d.Time(before))
		if err != nil {
			return err
		}
		var ids []any
		for r.Next() {
			var id string
			if err := r.Scan(&id); err != nil {
				r.Close()
				return err
			}
			ids = append(ids, id)
		}
		r.Close()
		if len(ids) == 0 {
			return r.Err()
		}
		_, err = ex.Exec(ctx, fmt.Sprintf("DELETE FROM %s WHERE id IN (%s)", o.table(), inList(d, len(ids))), ids...)
		n = len(ids)
		return err
	})
	return n, err
}

// Inbox is the inbox in tars_inbox_message (or Table).
type Inbox struct {
	DB    *DB
	Table string
}

var _ data.InboxStore = Inbox{}

func (i Inbox) Claim(ctx context.Context, consumer, eventID, eventType string, now time.Time) (bool, error) {
	if i.DB.Tx(ctx) == nil {
		return false, errors.New("sqldb: no open transaction: claim inside DB.Run")
	}
	t := i.Table
	if t == "" {
		t = "tars_inbox_message"
	}
	d := i.DB.Dialect
	ex := i.DB.On(ctx)
	r, err := ex.Query(ctx, fmt.Sprintf("SELECT event_type FROM %s WHERE consumer = ? AND event_id = %s", t, d.UUID), consumer, eventID)
	if err != nil {
		return false, err
	}
	seen := r.Next()
	r.Close()
	if seen {
		return false, nil
	}
	_, err = ex.Exec(ctx, fmt.Sprintf("INSERT INTO %s (consumer, event_id, event_type, processed_at) VALUES (?, %s, ?, ?)", t, d.UUID), consumer, eventID, eventType, d.Time(now))
	return err == nil, err
}

// parseTime reads a time a driver returned as text: ISO 8601 (SQLite) or MySQL's "2006-01-02 15:04:05.000" in UTC.
func parseTime(s string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t, nil
	}
	return time.ParseInLocation("2006-01-02 15:04:05.999999", s, time.UTC)
}
