// Package sqlwebhooks keeps webhook endpoints and messages in the tables .NET and Node share
// (spec/sql/webhooks.{postgres,sqlite}.sql, shipped by sqldb.Schema("webhooks", ...)): the repository, the publisher
// that writes in the caller's transaction, and the dispatcher's delivery store.
package sqlwebhooks

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/data/sqldb"
	"github.com/leonardopottmayer/tars/go/webhooks"
)

// Endpoint is a registered receiver.
type Endpoint struct {
	ID, Owner, URL  string // Owner empty: the application's own
	Scheme          webhooks.Scheme
	EventTypes      []string // empty: every type
	ProtectedSecret string
	KeyID           string
	Algorithm       string
	CreatedAt       time.Time
	DisabledAt      *time.Time
	FailingSince    *time.Time
}

// Message is one event for one endpoint.
type Message struct {
	ID, EndpointID, WebhookID, EventType string
	Status                               string // pending | delivered | failed
	Attempts                             int
	CreatedAt                            time.Time
	NextAttemptAt, DeliveredAt           *time.Time
	LastStatusCode                       *int
	LastError                            *string
}

// Store is the repository, the publisher and the delivery store over one database.
type Store struct {
	DB                          *sqldb.DB
	EndpointTable, MessageTable string // defaults tars_webhook_endpoint, tars_webhook_message
	Now                         func() time.Time
}

var (
	_ webhooks.Publisher     = (*Store)(nil)
	_ webhooks.DeliveryStore = (*Store)(nil)
)

func (s *Store) endpoints() string { return or(s.EndpointTable, "tars_webhook_endpoint") }
func (s *Store) messages() string  { return or(s.MessageTable, "tars_webhook_message") }
func (s *Store) now() time.Time {
	if s.Now == nil {
		return time.Now()
	}
	return s.Now()
}

func or(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

func (s *Store) t(t *time.Time) any {
	if t == nil {
		return nil
	}
	return s.DB.Dialect.Time(*t)
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (s *Store) endpointColumns() string {
	d := s.DB.Dialect
	return d.Text("id") + ", owner, url, scheme, event_types, protected_secret, key_id, algorithm, created_at, disabled_at, failing_since"
}

// AddEndpoint registers e.
func (s *Store) AddEndpoint(ctx context.Context, e Endpoint) error {
	d := s.DB.Dialect
	_, err := s.DB.On(ctx).Exec(ctx, fmt.Sprintf("INSERT INTO %s (id, owner, url, scheme, event_types, protected_secret, key_id, algorithm, created_at, disabled_at, failing_since) VALUES (%s, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", s.endpoints(), d.UUID),
		e.ID, nullable(e.Owner), e.URL, string(e.Scheme), strings.Join(e.EventTypes, " "), e.ProtectedSecret, nullable(e.KeyID), nullable(e.Algorithm), d.Time(e.CreatedAt), s.t(e.DisabledAt), s.t(e.FailingSince))
	return err
}

// FindEndpoint is the endpoint id, or nil.
func (s *Store) FindEndpoint(ctx context.Context, id string) (*Endpoint, error) {
	es, err := s.queryEndpoints(ctx, s.DB.On(ctx), "id = "+s.DB.Dialect.UUID, id)
	if err != nil || len(es) == 0 {
		return nil, err
	}
	return &es[0], nil
}

// ListEndpoints lists the endpoints of owner (empty: the application's own), oldest first.
func (s *Store) ListEndpoints(ctx context.Context, owner string) ([]Endpoint, error) {
	return s.listEndpoints(ctx, s.DB.On(ctx), owner)
}

func (s *Store) listEndpoints(ctx context.Context, ex sqldb.Executor, owner string) ([]Endpoint, error) {
	if owner == "" {
		return s.queryEndpoints(ctx, ex, "owner IS NULL ORDER BY created_at")
	}
	return s.queryEndpoints(ctx, ex, "owner = ? ORDER BY created_at", owner)
}

// UpdateEndpoint writes every field of e but its id and creation time.
func (s *Store) UpdateEndpoint(ctx context.Context, e Endpoint) error {
	_, err := s.DB.On(ctx).Exec(ctx, fmt.Sprintf("UPDATE %s SET owner = ?, url = ?, scheme = ?, event_types = ?, protected_secret = ?, key_id = ?, algorithm = ?, disabled_at = ?, failing_since = ? WHERE id = %s", s.endpoints(), s.DB.Dialect.UUID),
		nullable(e.Owner), e.URL, string(e.Scheme), strings.Join(e.EventTypes, " "), e.ProtectedSecret, nullable(e.KeyID), nullable(e.Algorithm), s.t(e.DisabledAt), s.t(e.FailingSince), e.ID)
	return err
}

// RemoveEndpoint deletes the endpoint and its messages.
func (s *Store) RemoveEndpoint(ctx context.Context, id string) error {
	return s.DB.Run(ctx, func(ctx context.Context) error {
		ex, u := s.DB.On(ctx), s.DB.Dialect.UUID
		// Not every database enforces the cascade (SQLite needs a pragma).
		if _, err := ex.Exec(ctx, fmt.Sprintf("DELETE FROM %s WHERE endpoint_id = %s", s.messages(), u), id); err != nil {
			return err
		}
		_, err := ex.Exec(ctx, fmt.Sprintf("DELETE FROM %s WHERE id = %s", s.endpoints(), u), id)
		return err
	})
}

// ListMessages lists the latest messages of an endpoint, newest first.
func (s *Store) ListMessages(ctx context.Context, endpointID string, limit int) ([]Message, error) {
	d := s.DB.Dialect
	if limit <= 0 {
		limit = 50
	}
	r, err := s.DB.On(ctx).Query(ctx, d.Select(sqldb.Query{
		Columns: d.Text("id") + ", " + d.Text("endpoint_id") + ", " + d.Text("webhook_id") + ", event_type, status, attempts, created_at, next_attempt_at, delivered_at, last_status_code, last_error",
		Table:   s.messages(), Where: "endpoint_id = " + d.UUID, Order: "created_at DESC, id DESC", Limit: limit,
	}), endpointID)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var out []Message
	for r.Next() {
		var (
			m                        Message
			created, next, delivered any
			code                     sql.NullInt64
			lastErr                  sql.NullString
		)
		if err := r.Scan(&m.ID, &m.EndpointID, &m.WebhookID, &m.EventType, &m.Status, &m.Attempts, &created, &next, &delivered, &code, &lastErr); err != nil {
			return nil, err
		}
		m.ID, m.EndpointID, m.WebhookID = strings.ToLower(m.ID), strings.ToLower(m.EndpointID), strings.ToLower(m.WebhookID)
		if m.CreatedAt, err = sqldb.ScanTime(created); err != nil {
			return nil, err
		}
		if m.NextAttemptAt, err = optTime(next); err != nil {
			return nil, err
		}
		if m.DeliveredAt, err = optTime(delivered); err != nil {
			return nil, err
		}
		if code.Valid {
			c := int(code.Int64)
			m.LastStatusCode = &c
		}
		if lastErr.Valid {
			m.LastError = &lastErr.String
		}
		out = append(out, m)
	}
	return out, r.Err()
}

// Resend puts a message back in the queue, due now, with its attempts reset.
func (s *Store) Resend(ctx context.Context, messageID string) error {
	d := s.DB.Dialect
	_, err := s.DB.On(ctx).Exec(ctx, fmt.Sprintf("UPDATE %s SET status = 'pending', attempts = 0, next_attempt_at = ?, delivered_at = NULL WHERE id = %s", s.messages(), d.UUID), d.Time(s.now()), messageID)
	return err
}

func optTime(v any) (*time.Time, error) {
	if v == nil {
		return nil, nil
	}
	t, err := sqldb.ScanTime(v)
	return &t, err
}

func (s *Store) queryEndpoints(ctx context.Context, ex sqldb.Executor, where string, args ...any) ([]Endpoint, error) {
	r, err := ex.Query(ctx, fmt.Sprintf("SELECT %s FROM %s WHERE %s", s.endpointColumns(), s.endpoints(), where), args...)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var out []Endpoint
	for r.Next() {
		var (
			e                          Endpoint
			owner, keyID, alg          sql.NullString
			scheme, types              string
			created, disabled, failing any
		)
		if err := r.Scan(&e.ID, &owner, &e.URL, &scheme, &types, &e.ProtectedSecret, &keyID, &alg, &created, &disabled, &failing); err != nil {
			return nil, err
		}
		e.ID, e.Owner, e.KeyID, e.Algorithm = strings.ToLower(e.ID), owner.String, keyID.String, alg.String
		e.Scheme, e.EventTypes = webhooks.Scheme(scheme), strings.Fields(types)
		if e.CreatedAt, err = sqldb.ScanTime(created); err != nil {
			return nil, err
		}
		if e.DisabledAt, err = optTime(disabled); err != nil {
			return nil, err
		}
		if e.FailingSince, err = optTime(failing); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, r.Err()
}

// Publish writes ev for every enabled endpoint of owner that subscribes to its type, in the transaction of ctx.
func (s *Store) Publish(ctx context.Context, ev webhooks.Event, owner string) error {
	if s.DB.Tx(ctx) == nil {
		return errors.New("sqlwebhooks: no open transaction: publish inside DB.Run, with the change it reports")
	}
	ex, d := s.DB.On(ctx), s.DB.Dialect
	all, err := s.listEndpoints(ctx, ex, owner)
	if err != nil {
		return err
	}
	// ponytail: subscriptions are filtered in memory; an index on the types when an owner has thousands of endpoints.
	var targets []Endpoint
	for _, e := range all {
		if e.DisabledAt == nil && (len(e.EventTypes) == 0 || slices.Contains(e.EventTypes, ev.Type)) {
			targets = append(targets, e)
		}
	}
	if len(targets) == 0 {
		return nil
	}
	body, err := webhooks.Payload(ev)
	if err != nil {
		return err
	}
	at := d.Time(s.now())
	for _, e := range targets {
		id, _ := uuid.NewV7()
		if _, err := ex.Exec(ctx, fmt.Sprintf("INSERT INTO %s (id, endpoint_id, webhook_id, event_type, body, status, attempts, created_at, next_attempt_at) VALUES (%s, %s, %s, ?, ?, 'pending', 0, ?, ?)", s.messages(), d.UUID, d.UUID, d.UUID),
			id.String(), e.ID, ev.ID, ev.Type, body, at, at); err != nil {
			return err
		}
	}
	return nil
}

func inList(d sqldb.Dialect, n int) string {
	return strings.TrimSuffix(strings.Repeat(d.UUID+", ", n), ", ")
}

// Lease claims the due messages until until, with their endpoints.
func (s *Store) Lease(ctx context.Context, now, until time.Time, batch int) ([]webhooks.Delivery, error) {
	d := s.DB.Dialect
	var out []webhooks.Delivery
	err := s.DB.Run(ctx, func(ctx context.Context) error {
		ex := s.DB.On(ctx)
		r, err := ex.Query(ctx, d.Select(sqldb.Query{
			Columns: d.Text("id") + ", " + d.Text("endpoint_id") + ", " + d.Text("webhook_id") + ", body, attempts", Table: s.messages(),
			Where: "status = 'pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?", Order: "next_attempt_at, id", Limit: batch, Lock: true,
		}), d.Time(now))
		if err != nil {
			return err
		}
		var leased []webhooks.Delivery
		for r.Next() {
			var l webhooks.Delivery
			if err := r.Scan(&l.MessageID, &l.Endpoint.ID, &l.WebhookID, &l.Body, &l.Attempts); err != nil {
				r.Close()
				return err
			}
			l.MessageID, l.Endpoint.ID, l.WebhookID = strings.ToLower(l.MessageID), strings.ToLower(l.Endpoint.ID), strings.ToLower(l.WebhookID)
			leased = append(leased, l)
		}
		r.Close()
		if err := r.Err(); err != nil || len(leased) == 0 {
			return err
		}
		args := []any{d.Time(until)}
		var endpointIDs []any
		seen := map[string]bool{}
		for _, l := range leased {
			args = append(args, l.MessageID)
			if !seen[l.Endpoint.ID] {
				seen[l.Endpoint.ID] = true
				endpointIDs = append(endpointIDs, l.Endpoint.ID)
			}
		}
		if _, err := ex.Exec(ctx, fmt.Sprintf("UPDATE %s SET next_attempt_at = ? WHERE id IN (%s)", s.messages(), inList(d, len(leased))), args...); err != nil {
			return err
		}
		es, err := s.queryEndpoints(ctx, ex, "id IN ("+inList(d, len(endpointIDs))+")", endpointIDs...)
		if err != nil {
			return err
		}
		byID := map[string]Endpoint{}
		for _, e := range es {
			byID[e.ID] = e
		}
		for i, l := range leased {
			e := byID[l.Endpoint.ID]
			leased[i].Endpoint = webhooks.DeliveryEndpoint{ID: e.ID, URL: e.URL, Scheme: e.Scheme, ProtectedSecret: e.ProtectedSecret,
				KeyID: e.KeyID, Algorithm: e.Algorithm, Disabled: e.DisabledAt != nil, FailingSince: e.FailingSince}
		}
		out = leased
		return nil
	})
	return out, err
}

// Record writes the outcome of each attempt and the endpoint's failing and disabled state, in the order they ended.
func (s *Store) Record(ctx context.Context, results []webhooks.DeliveryResult) error {
	d := s.DB.Dialect
	sorted := slices.Clone(results)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].At.Before(sorted[j].At) })
	return s.DB.Run(ctx, func(ctx context.Context) error {
		ex := s.DB.On(ctx)
		for _, r := range sorted {
			status := "failed"
			if r.Delivered {
				status = "delivered"
			} else if r.NextAttemptAt != nil {
				status = "pending"
			}
			var code, delivered any
			if r.Status != 0 {
				code = r.Status
			}
			if r.Delivered {
				delivered = d.Time(r.At)
			}
			msg := r.Error
			if len(msg) > 2000 {
				msg = msg[:2000]
			}
			if _, err := ex.Exec(ctx, fmt.Sprintf("UPDATE %s SET attempts = attempts + 1, status = ?, last_status_code = ?, last_error = ?, next_attempt_at = ?, delivered_at = ? WHERE id = %s", s.messages(), d.UUID),
				status, code, nullable(msg), s.t(r.NextAttemptAt), delivered, r.MessageID); err != nil {
				return err
			}
			var err error
			at := d.Time(r.At)
			switch {
			case r.Delivered:
				_, err = ex.Exec(ctx, fmt.Sprintf("UPDATE %s SET failing_since = NULL WHERE id = %s", s.endpoints(), d.UUID), r.EndpointID)
			case r.DisableEndpoint:
				_, err = ex.Exec(ctx, fmt.Sprintf("UPDATE %s SET failing_since = COALESCE(failing_since, ?), disabled_at = COALESCE(disabled_at, ?) WHERE id = %s", s.endpoints(), d.UUID), at, at, r.EndpointID)
			default:
				_, err = ex.Exec(ctx, fmt.Sprintf("UPDATE %s SET failing_since = COALESCE(failing_since, ?) WHERE id = %s", s.endpoints(), d.UUID), at, r.EndpointID)
			}
			if err != nil {
				return err
			}
		}
		return nil
	})
}

// Purge deletes up to batch delivered messages delivered before deliveredBefore.
func (s *Store) Purge(ctx context.Context, deliveredBefore time.Time, batch int) (int, error) {
	d := s.DB.Dialect
	n := 0
	err := s.DB.Run(ctx, func(ctx context.Context) error {
		ex := s.DB.On(ctx)
		r, err := ex.Query(ctx, d.Select(sqldb.Query{Columns: d.Text("id"), Table: s.messages(), Where: "status = 'delivered' AND delivered_at < ?", Order: "delivered_at, id", Limit: batch}), d.Time(deliveredBefore))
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
		_, err = ex.Exec(ctx, fmt.Sprintf("DELETE FROM %s WHERE id IN (%s)", s.messages(), inList(d, len(ids))), ids...)
		n = len(ids)
		return err
	})
	return n, err
}
