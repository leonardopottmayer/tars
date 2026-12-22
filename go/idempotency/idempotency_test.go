package idempotency_test

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/idempotency"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/web"
)

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

type expect struct {
	Action string
	Error  string
}

func (e *expect) UnmarshalJSON(b []byte) error {
	if b[0] == '"' {
		e.Action = strings.Trim(string(b), `"`)
		return nil
	}
	var v struct{ Error string }
	err := json.Unmarshal(b, &v)
	e.Error = v.Error
	return err
}

func TestConformance(t *testing.T) {
	var v struct {
		Fingerprints []struct{ Method, Target, Body, Fingerprint string }
		StorageKeys  []struct {
			Tenant, Subject *string
			Key, StorageKey string
		}
		Headers []struct {
			Header string
			Expect struct{ Key, Error string }
		}
		Outcomes []struct {
			Required bool
			Header   *string
			Stored   *struct {
				State       string
				SameRequest bool
			}
			Expect expect
			Reason string
		}
		Kept []struct {
			Status int
			Kept   bool
		}
	}
	conformance.Load(t, "idempotency", &v)
	for _, c := range v.Fingerprints {
		if idempotency.Fingerprint(c.Method, c.Target, []byte(c.Body)) != c.Fingerprint {
			t.Errorf("fingerprint %+v", c)
		}
	}
	for _, c := range v.StorageKeys {
		if idempotency.StorageKey(str(c.Tenant), str(c.Subject), c.Key) != c.StorageKey {
			t.Errorf("storage key %+v", c)
		}
	}
	for _, c := range v.Headers {
		key, ok := idempotency.ParseKey(c.Header)
		if (c.Expect.Error != "") == ok || (ok && key != c.Expect.Key) {
			t.Errorf("header %q: %q %v", c.Header, key, ok)
		}
	}
	for _, c := range v.Kept {
		if idempotency.IsKept(c.Status) != c.Kept {
			t.Errorf("kept %d", c.Status)
		}
	}
	for i, c := range v.Outcomes {
		ctx := t.Context()
		store := &idempotency.Store{Cache: caching.NewMemory(caching.Options{})}
		if c.Stored != nil {
			body := "same"
			if !c.Stored.SameRequest {
				body = "other"
			}
			k := "k1"
			d, err := store.Begin(ctx, idempotency.Request{Method: "POST", Target: "/orders", Body: []byte(body), Header: &k})
			if err != nil {
				t.Fatal(err)
			}
			if c.Stored.State == "completed" {
				_ = d.Finish(ctx, &idempotency.Response{Status: 201, Body: []byte("{}")})
			}
		}
		d, err := store.Begin(ctx, idempotency.Request{Method: "POST", Target: "/orders", Body: []byte("same"), Header: c.Header, Required: c.Required})
		var e *core.Error
		got := ""
		switch {
		case errors.As(err, &e):
			got = e.Code
		case err != nil:
			t.Fatal(err)
		case d.Replay != nil:
			got = "replay"
		case d.Run:
			got = "run"
		default:
			got = "run-without"
		}
		if want := c.Expect.Action + c.Expect.Error; got != want {
			t.Errorf("outcome %d (%s): %s, want %s", i, c.Reason, got, want)
		}
	}
}

func TestMiddleware(t *testing.T) {
	store := &idempotency.Store{Cache: caching.NewMemory(caching.Options{}), ClaimTimeout: time.Minute}
	runs := 0
	h := store.Middleware(true, web.Options{})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		runs++
		b, _ := io.ReadAll(r.Body)
		if string(b) == "fail" {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Location", "/orders/1")
		w.WriteHeader(201)
		io.WriteString(w, `{"id":1}`)
	}))
	send := func(key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/orders?x=1", strings.NewReader(body))
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	if rec := send("k1", "a"); rec.Code != 201 || rec.Body.String() != `{"id":1}` || rec.Header().Get("Idempotent-Replayed") != "" {
		t.Fatal(rec.Code, rec.Body.String())
	}
	rec := send(`"k1"`, "a")
	if rec.Code != 201 || rec.Body.String() != `{"id":1}` || rec.Header().Get("Idempotent-Replayed") != "true" ||
		rec.Header().Get("Location") != "/orders/1" || rec.Header().Get("Content-Type") != "application/json" || runs != 1 {
		t.Fatal(rec.Code, rec.Header(), runs)
	}
	if rec := send("k1", "b"); rec.Code != 422 || !strings.Contains(rec.Body.String(), "Tars.IdempotencyKeyReused") {
		t.Fatal(rec.Code, rec.Body.String())
	}
	if rec := send("", "a"); rec.Code != 400 || !strings.Contains(rec.Body.String(), "Tars.IdempotencyKeyMissing") {
		t.Fatal(rec.Code, rec.Body.String())
	}
	send("k2", "fail")
	if send("k2", "fail"); runs != 3 {
		t.Fatal("a 503 was kept", runs)
	}
}
