package webhooks_test

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/dataprotection"
	"github.com/leonardopottmayer/tars/go/httpsignatures"
	"github.com/leonardopottmayer/tars/go/signatures"
	"github.com/leonardopottmayer/tars/go/web"
	"github.com/leonardopottmayer/tars/go/webhooks"
)

type memStore struct {
	queue   []webhooks.Delivery
	results []webhooks.DeliveryResult
}

func (m *memStore) Lease(context.Context, time.Time, time.Time, int) ([]webhooks.Delivery, error) {
	q := m.queue
	m.queue = nil
	return q, nil
}
func (m *memStore) Record(_ context.Context, r []webhooks.DeliveryResult) error {
	m.results = append(m.results, r...)
	return nil
}
func (m *memStore) Purge(context.Context, time.Time, int) (int, error) { return 0, nil }

// Sends both schemes through the dispatcher to a receiver; the receiver drops the duplicate and releases a failure.
func TestRoundTrip(t *testing.T) {
	protector, _ := dataprotection.New(map[string]string{"v1": "ZXhhbXBsZS1vbmx5LWtleS1kby1ub3QtdXNlLWl0ISE="}, "v1")
	standard := webhooks.NewStandardSecret()
	rfc := signatures.Key{ID: "rfc", Algorithm: "hmac-sha256", Secret: []byte("0123456789abcdef0123456789abcdef")}
	receiver := webhooks.Receiver{
		Sources: map[string]webhooks.Source{
			"standard": {Keys: []string{standard}},
			"rfc":      {Scheme: webhooks.HTTPSignatures, HTTPSignatureKeys: signatures.Keys{rfc}},
		},
		Duplicates: webhooks.CacheDuplicates{Cache: caching.NewMemory(caching.Options{})},
		HTTP:       webhooks.HTTPVerifier{Verifier: httpsigVerifier()},
	}
	var handled, failNext atomic.Int32
	mux := http.NewServeMux()
	for _, source := range []string{"standard", "rfc"} {
		mux.Handle("POST /hooks/"+source, receiver.Middleware(source, web.Options{}.WriteError)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if failNext.CompareAndSwap(1, 0) {
				w.WriteHeader(500)
				return
			}
			handled.Add(1)
			w.WriteHeader(204)
		})))
	}
	srv := httptest.NewServer(mux)
	defer srv.Close()

	endpoint := func(id, path string, scheme webhooks.Scheme, secret, keyID, alg string) webhooks.DeliveryEndpoint {
		return webhooks.DeliveryEndpoint{ID: id, URL: srv.URL + path, Scheme: scheme, ProtectedSecret: protector.Protect(secret, webhooks.ProtectionContext(id)), KeyID: keyID, Algorithm: alg}
	}
	eps := []webhooks.DeliveryEndpoint{
		endpoint("ep-standard", "/hooks/standard?x=1", webhooks.StandardWebhooks, standard, "", ""),
		endpoint("ep-rfc", "/hooks/rfc", webhooks.HTTPSignatures, base64.StdEncoding.EncodeToString(rfc.Secret), "rfc", "hmac-sha256"),
	}
	store := &memStore{}
	d := webhooks.NewDispatcher(webhooks.DispatcherOptions{Store: store, Sender: webhooks.HTTPSender(webhooks.HTTPSenderOptions{Protector: protector})})
	send := func(webhookID string) []webhooks.DeliveryResult {
		store.results = nil
		for i, ep := range eps {
			store.queue = append(store.queue, webhooks.Delivery{MessageID: string(rune('a' + i)), WebhookID: webhookID, Body: []byte(`{"n":1}`), Endpoint: ep})
		}
		if n, err := d.DispatchOnce(context.Background()); err != nil || n != 2 {
			t.Fatal(n, err)
		}
		return store.results
	}

	for _, r := range send("w1") {
		if !r.Delivered || r.Status != 204 {
			t.Fatalf("%+v", r)
		}
	}
	if send("w1"); handled.Load() != 2 {
		t.Fatalf("the duplicate ran: %d", handled.Load())
	}
	failNext.Store(1)
	results := send("w2")
	failed := 0
	for _, r := range results {
		if !r.Delivered {
			failed++
			if r.Status != 500 || r.NextAttemptAt == nil {
				t.Fatalf("%+v", r)
			}
		}
	}
	if failed != 1 || handled.Load() != 3 {
		t.Fatalf("failed %d, handled %d", failed, handled.Load())
	}
	if send("w2"); handled.Load() != 4 {
		t.Fatalf("a released id was not retried: %d", handled.Load())
	}

	// A bad signature is a 401 problem.
	res, _ := http.Post(srv.URL+"/hooks/standard", "application/json", nil)
	if res.StatusCode != 401 || res.Header.Get("content-type") != "application/problem+json" {
		t.Fatal(res.Status, res.Header)
	}
}

func httpsigVerifier() httpsignatures.Verifier {
	return httpsignatures.Verifier{Algorithms: signatures.NewCatalog()}
}
