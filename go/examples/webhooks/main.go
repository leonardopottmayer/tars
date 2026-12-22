// An app that sends webhooks (from its own SQLite database) and receives them, with the API of the .NET and Node
// examples, so they can send to each other: POST /endpoints, POST /orders/{id}/paid, POST /dispatch,
// POST /hooks/{standard,rfc}, GET /received.
//
//	ADDR=127.0.0.1:8080 go run ./examples/webhooks
package main

import (
	"context"
	"database/sql"
	"encoding/base64"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/data/sqldb"
	"github.com/leonardopottmayer/tars/go/dataprotection"
	"github.com/leonardopottmayer/tars/go/httpsignatures"
	"github.com/leonardopottmayer/tars/go/signatures"
	"github.com/leonardopottmayer/tars/go/web"
	"github.com/leonardopottmayer/tars/go/webhooks"
	"github.com/leonardopottmayer/tars/go/webhooks/sqlwebhooks"

	_ "modernc.org/sqlite"
)

// The settings the .NET and Node examples have, so they can send to each other.
const (
	protectionKey  = "ZXhhbXBsZS1vbmx5LWtleS1kby1ub3QtdXNlLWl0ISE="
	standardSecret = "whsec_ZXhhbXBsZS1zdGFuZGFyZC1zZWNyZXQtMzItYnl0ZXM="
	rfcKeyID       = "example-rfc-key"
	rfcSecret      = "ZXhhbXBsZS1yZmMtOTQyMS1obWFjLXNlY3JldC0zMiE="
)

type received struct {
	Source string `json:"source"`
	ID     string `json:"id"`
	Body   string `json:"body"`
}

// newApp returns the app and what closes its database.
func newApp(file string) (http.Handler, func() error, error) {
	conn, err := sql.Open("sqlite", file)
	if err != nil {
		return nil, nil, err
	}
	conn.SetMaxOpenConns(1)
	db := &sqldb.DB{DB: conn, Dialect: sqldb.SQLite}
	if err := db.CreateTables(context.Background(), "main", "webhooks"); err != nil {
		return nil, nil, err
	}
	store := &sqlwebhooks.Store{DB: db}
	protector, err := dataprotection.New(map[string]string{"v1": protectionKey}, "v1")
	if err != nil {
		return nil, nil, err
	}
	algorithms := signatures.NewCatalog()
	dispatcher := webhooks.NewDispatcher(webhooks.DispatcherOptions{Store: store, Sender: webhooks.HTTPSender(webhooks.HTTPSenderOptions{Protector: protector, Algorithms: algorithms})})
	secret, _ := base64.StdEncoding.DecodeString(rfcSecret)
	receiver := webhooks.Receiver{
		Sources: map[string]webhooks.Source{
			"standard": {Keys: []string{standardSecret}},
			"rfc":      {Scheme: webhooks.HTTPSignatures, HTTPSignatureKeys: signatures.Keys{{ID: rfcKeyID, Algorithm: "hmac-sha256", Secret: secret}}},
		},
		Duplicates: webhooks.CacheDuplicates{Cache: caching.NewMemory(caching.Options{})},
		HTTP:       webhooks.HTTPVerifier{Verifier: httpsignatures.Verifier{Algorithms: algorithms}},
	}

	var (
		mu  sync.Mutex
		got = []received{}
	)
	o := web.Options{}
	mux := http.NewServeMux()
	mux.Handle("POST /endpoints", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
		var in struct {
			URL, Scheme, Secret, KeyID, Algorithm string
			EventTypes                            []string
		}
		if err := web.Decode(r, &in); err != nil {
			return err
		}
		id := uuid.NewString()
		scheme := webhooks.StandardWebhooks
		if in.Scheme == "HttpSignatures" {
			scheme = webhooks.HTTPSignatures
		}
		if err := store.AddEndpoint(r.Context(), sqlwebhooks.Endpoint{ID: id, URL: in.URL, Scheme: scheme, EventTypes: in.EventTypes, KeyID: in.KeyID, Algorithm: in.Algorithm,
			CreatedAt: time.Now(), ProtectedSecret: protector.Protect(in.Secret, webhooks.ProtectionContext(id))}); err != nil {
			return err
		}
		return web.JSON(w, http.StatusOK, map[string]string{"id": id})
	}))
	mux.Handle("POST /orders/{id}/paid", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
		err := db.Run(r.Context(), func(ctx context.Context) error {
			// ... the order's own change goes here, in the same transaction ...
			return store.Publish(ctx, webhooks.Event{ID: uuid.NewString(), Type: "orders.order-paid", Version: 1, OccurredAt: time.Now(), Data: map[string]string{"orderId": r.PathValue("id")}}, "")
		})
		if err == nil {
			w.WriteHeader(http.StatusAccepted)
		}
		return err
	}))
	mux.Handle("POST /dispatch", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
		n, err := dispatcher.DispatchOnce(r.Context())
		if err != nil {
			return err
		}
		return web.JSON(w, http.StatusOK, map[string]int{"sent": n})
	}))
	for _, source := range []string{"standard", "rfc"} {
		mux.Handle("POST /hooks/"+source, receiver.Middleware(source, o.WriteError)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			got = append(got, received{source, r.Header.Get(webhooks.HeaderID), string(body)})
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		})))
	}
	mux.HandleFunc("GET /received", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		_ = web.JSON(w, http.StatusOK, got)
	})
	return o.Recover(o.Mux(mux)), conn.Close, nil
}

func main() {
	addr := os.Getenv("ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	app, _, err := newApp(filepath.Join(os.TempDir(), "tars-go-webhooks-"+uuid.NewString()+".db"))
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, app))
}
