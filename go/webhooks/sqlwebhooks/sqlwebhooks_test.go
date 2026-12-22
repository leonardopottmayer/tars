package sqlwebhooks_test

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/data/sqldb"
	"github.com/leonardopottmayer/tars/go/webhooks"
	"github.com/leonardopottmayer/tars/go/webhooks/sqlwebhooks"

	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

var t0 = time.Date(2026, 12, 17, 13, 0, 0, 0, time.UTC)

func TestSQLite(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "tars.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)
	run(t, &sqldb.DB{DB: db, Dialect: sqldb.SQLite}, "main", "")
}

func TestPostgres(t *testing.T) {
	url := os.Getenv("POSTGRES_URL")
	if url == "" {
		t.Skip("POSTGRES_URL not set")
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	schema := "tars_webhooks_" + strings.ReplaceAll(uuid.NewString()[:8], "-", "")
	if _, err := db.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	defer db.Exec("DROP SCHEMA " + schema + " CASCADE")
	run(t, &sqldb.DB{DB: db, Dialect: sqldb.Postgres}, schema, schema+".")
}

func run(t *testing.T, db *sqldb.DB, schema, prefix string) {
	ctx := context.Background()
	if err := db.CreateTables(ctx, schema, "webhooks"); err != nil {
		t.Fatal(err)
	}
	now := t0
	s := &sqlwebhooks.Store{DB: db, EndpointTable: prefix + "tars_webhook_endpoint", MessageTable: prefix + "tars_webhook_message", Now: func() time.Time { return now }}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	endpoint := func(over func(*sqlwebhooks.Endpoint)) string {
		e := sqlwebhooks.Endpoint{ID: uuid.NewString(), URL: "https://x.example.com/hooks", Scheme: webhooks.StandardWebhooks, ProtectedSecret: "protected", CreatedAt: t0}
		if over != nil {
			over(&e)
		}
		must(s.AddEndpoint(ctx, e))
		return e.ID
	}
	all := endpoint(nil)
	paidOnly := endpoint(func(e *sqlwebhooks.Endpoint) { e.EventTypes = []string{"orders.order-paid"} })
	shipped := endpoint(func(e *sqlwebhooks.Endpoint) { e.EventTypes = []string{"orders.order-shipped"} })
	off := endpoint(func(e *sqlwebhooks.Endpoint) { e.DisabledAt = &t0 })
	other := endpoint(func(e *sqlwebhooks.Endpoint) { e.Owner = "tenant-1" })
	event := func() webhooks.Event {
		return webhooks.Event{ID: uuid.NewString(), Type: "orders.order-paid", Version: 1, OccurredAt: t0, Data: map[string]string{"orderId": "42"}}
	}

	if err := s.Publish(ctx, event(), ""); err == nil {
		t.Fatal("published outside a transaction")
	}
	e := event()
	must(db.Run(ctx, func(ctx context.Context) error { return s.Publish(ctx, e, "") }))
	must(db.Run(ctx, func(ctx context.Context) error { return s.Publish(ctx, event(), "tenant-1") }))
	for id, want := range map[string]int{all: 1, paidOnly: 1, shipped: 0, off: 0, other: 1} {
		ms, err := s.ListMessages(ctx, id, 0)
		must(err)
		if len(ms) != want {
			t.Fatalf("endpoint %s has %d messages, want %d", id, len(ms), want)
		}
	}
	ms, _ := s.ListMessages(ctx, all, 0)
	if m := ms[0]; m.WebhookID != e.ID || m.Status != "pending" || m.Attempts != 0 {
		t.Fatalf("message %+v", m)
	}

	// Lease, fail, retry, deliver.
	leased, err := s.Lease(ctx, t0, t0.Add(time.Minute), 10)
	must(err)
	if len(leased) != 3 {
		t.Fatalf("leased %d", len(leased))
	}
	if again, _ := s.Lease(ctx, t0, t0.Add(time.Minute), 10); len(again) != 0 {
		t.Fatal("a leased message was leased again")
	}
	var mine webhooks.Delivery
	for _, l := range leased {
		if l.Endpoint.ID == all {
			mine = l
		}
	}
	if mine.WebhookID != e.ID || !strings.Contains(string(mine.Body), `"orderId":"42"`) || mine.Endpoint.Scheme != webhooks.StandardWebhooks {
		t.Fatalf("delivery %+v", mine)
	}
	next := t0.Add(5 * time.Second)
	must(s.Record(ctx, []webhooks.DeliveryResult{{MessageID: mine.MessageID, EndpointID: all, At: t0, NextAttemptAt: &next, Status: 500, Error: "boom"}}))
	if ep, _ := s.FindEndpoint(ctx, all); ep.FailingSince == nil || !ep.FailingSince.Equal(t0) {
		t.Fatalf("failing since %v", ep.FailingSince)
	}
	if l, _ := s.Lease(ctx, next.Add(-time.Millisecond), next.Add(time.Minute), 10); len(l) != 0 {
		t.Fatal("leased before it was due")
	}
	l, _ := s.Lease(ctx, next, next.Add(time.Minute), 10)
	if len(l) != 1 || l[0].Attempts != 1 || l[0].Endpoint.FailingSince == nil {
		t.Fatalf("retry %+v", l)
	}
	must(s.Record(ctx, []webhooks.DeliveryResult{{MessageID: mine.MessageID, EndpointID: all, At: next, Delivered: true, Status: 204}}))
	if ep, _ := s.FindEndpoint(ctx, all); ep.FailingSince != nil {
		t.Fatal("a delivery keeps the endpoint failing")
	}
	ms, _ = s.ListMessages(ctx, all, 0)
	if m := ms[0]; m.Status != "delivered" || m.Attempts != 2 || m.LastStatusCode == nil || *m.LastStatusCode != 204 || m.DeliveredAt == nil || !m.DeliveredAt.Equal(next) {
		t.Fatalf("delivered %+v", m)
	}

	// Resend, then a 410 disables the endpoint and fails the message for good.
	now = t0.Add(6 * time.Second)
	must(s.Resend(ctx, mine.MessageID))
	l, _ = s.Lease(ctx, now, now.Add(time.Minute), 10)
	if len(l) != 1 || l[0].Attempts != 0 {
		t.Fatalf("resent %+v", l)
	}
	must(s.Record(ctx, []webhooks.DeliveryResult{{MessageID: mine.MessageID, EndpointID: all, At: now, DisableEndpoint: true, Status: 410}}))
	if ep, _ := s.FindEndpoint(ctx, all); ep.DisabledAt == nil || !ep.DisabledAt.Equal(now) {
		t.Fatal("not disabled")
	}
	ms, _ = s.ListMessages(ctx, all, 0)
	if ms[0].Status != "failed" || ms[0].NextAttemptAt != nil {
		t.Fatalf("after a 410: %+v", ms[0])
	}

	// Update, list by owner, purge, remove.
	ep, _ := s.FindEndpoint(ctx, other)
	ep.URL, ep.EventTypes = "https://new.example.com/", []string{"a.b"}
	must(s.UpdateEndpoint(ctx, *ep))
	if es, _ := s.ListEndpoints(ctx, "tenant-1"); len(es) != 1 || es[0].URL != "https://new.example.com/" || es[0].EventTypes[0] != "a.b" {
		t.Fatalf("endpoints %+v", es)
	}
	ms, _ = s.ListMessages(ctx, paidOnly, 0)
	must(s.Record(ctx, []webhooks.DeliveryResult{{MessageID: ms[0].ID, EndpointID: paidOnly, At: t0, Delivered: true, Status: 200}}))
	if n, err := s.Purge(ctx, t0.Add(time.Hour), 10); err != nil || n != 1 {
		t.Fatalf("purged %d (%v)", n, err)
	}
	must(s.RemoveEndpoint(ctx, other))
	if ep, _ := s.FindEndpoint(ctx, other); ep != nil {
		t.Fatal("not removed")
	}
	if ms, _ := s.ListMessages(ctx, other, 0); len(ms) != 0 {
		t.Fatal("messages survive their endpoint")
	}
}
