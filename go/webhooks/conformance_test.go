package webhooks_test

import (
	"context"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/httpsignatures"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/signatures"
	"github.com/leonardopottmayer/tars/go/webhooks"
)

type rawMessage struct {
	Method  string      `json:"method"`
	URL     string      `json:"url"`
	Status  int         `json:"status"`
	Headers [][2]string `json:"headers"`
	Body    string      `json:"body"`
}

type vectors struct {
	StandardWebhooks struct {
		V1 []struct {
			Reason, Secret, ID, Body, Signature string
			Timestamp                           int64
		} `json:"v1"`
		V2a []struct {
			Reason, PrivateKey, EndpointID, ID, Body, Signature string
			Timestamp                                           int64
		} `json:"v2a"`
		Verify struct {
			Now              int64
			EndpointID       string
			Secrets          []string
			PublicKeys       []string
			ToleranceSeconds int64
			Cases            []struct {
				Reason, Fails, Body string
				Headers             map[string]string
			}
		}
	}
	HTTPSignatures struct {
		Keys map[string]struct {
			Alg, Secret, PrivateKey, PublicKey string
		}
		Messages    map[string]rawMessage
		RFCExamples []struct {
			Label, Message, Keyid, SignatureInput, SignatureBase, Signature string
			Deterministic                                                   bool
		} `json:"rfcExamples"`
		Components []struct {
			Message   rawMessage
			Component string
			Value     string
			Fails     bool
		}
		Profile []struct {
			Keyid, URL, WebhookID, Body string
			Created                     int64
			Headers                     map[string]string
		}
		ProfileVerify struct {
			Now   int64
			Cases []struct {
				Reason, Fails string
				Request       struct {
					Method, URL, Body string
					Headers           map[string]string
				}
			}
		}
	}
	ContentDigests []struct{ Body, Algorithm, Value string }
	Delivery       struct {
		MaxAttempts     int
		ScheduleSeconds []int64
		Outcomes        []struct {
			Status  *int
			Outcome string
		}
		NextAttempt []struct {
			FailedAttempt int
			RetryAfter    string
			FailedAt      int64
			DelaySeconds  *int64
		}
	}
}

func load(t *testing.T) vectors {
	var v vectors
	conformance.Load(t, "webhooks", &v)
	return v
}

func codeOf(t *testing.T, err error) string {
	t.Helper()
	if err == nil {
		return ""
	}
	e, ok := core.AsError(err)
	if !ok || e.Status() != 401 {
		t.Fatalf("not a 401 *core.Error: %v", err)
	}
	return e.Code
}

func headers(m map[string]string) []webhooks.Header {
	var out []webhooks.Header
	for k, v := range m {
		out = append(out, webhooks.Header{k, v})
	}
	return out
}

func at(s int64) func() time.Time { return func() time.Time { return time.Unix(s, 0) } }

func TestStandardWebhooks(t *testing.T) {
	v := load(t).StandardWebhooks
	if len(v.V1) == 0 || len(v.V2a) == 0 || len(v.Verify.Cases) == 0 {
		t.Fatal("no vectors")
	}
	for _, c := range v.V1 {
		hs, err := webhooks.SignStandard(webhooks.Outgoing{ID: c.ID, Timestamp: time.Unix(c.Timestamp, 0), Body: []byte(c.Body)}, webhooks.StandardKeys{Keys: []string{c.Secret}})
		if err != nil || hs[0][1] != c.ID || hs[1][1] != strconv.FormatInt(c.Timestamp, 10) || hs[2][1] != c.Signature {
			t.Errorf("v1 %s: %v %v", c.Reason, hs, err)
		}
	}
	for _, c := range v.V2a {
		hs, err := webhooks.SignStandard(webhooks.Outgoing{ID: c.ID, Timestamp: time.Unix(c.Timestamp, 0), Body: []byte(c.Body)}, webhooks.StandardKeys{Keys: []string{c.PrivateKey}, EndpointID: c.EndpointID})
		if err != nil || hs[2][1] != c.Signature {
			t.Errorf("v2a %s: %v %v", c.Reason, hs, err)
		}
	}
	vf := webhooks.StandardVerifier{Now: at(v.Verify.Now), Tolerance: time.Duration(v.Verify.ToleranceSeconds) * time.Second}
	keys := webhooks.StandardKeys{Keys: append(append([]string{}, v.Verify.Secrets...), v.Verify.PublicKeys...), EndpointID: v.Verify.EndpointID}
	for _, c := range v.Verify.Cases {
		err := vf.Verify(webhooks.Incoming{Method: "POST", URL: "https://hooks.example.com/", Headers: headers(c.Headers), Body: []byte(c.Body)}, keys)
		if got := codeOf(t, err); got != c.Fails {
			t.Errorf("verify %s: got %q, want %q", c.Reason, got, c.Fails)
		}
	}
	secret := webhooks.NewStandardSecret()
	hs, _ := webhooks.SignStandard(webhooks.Outgoing{ID: "msg_1", Timestamp: time.Unix(1_000_000, 0), Body: []byte("{}")}, webhooks.StandardKeys{Keys: []string{secret}})
	if err := (webhooks.StandardVerifier{Now: at(1_000_000)}).Verify(webhooks.Incoming{Headers: hs, Body: []byte("{}")}, webhooks.StandardKeys{Keys: []string{secret}}); err != nil {
		t.Error("a new secret doesn't round-trip:", err)
	}
}

// parseInput is a plain read of the vector's signature-input (strings and integers only).
func parseInput(label, s string) httpsignatures.Input {
	value := s[len(label)+1:]
	end := strings.IndexByte(value, ')')
	in := httpsignatures.Input{Label: label, Components: strings.Fields(value[1:end])}
	for _, p := range strings.Split(value[end+1:], ";") {
		if p == "" {
			continue
		}
		name, raw, _ := strings.Cut(p, "=")
		if strings.HasPrefix(raw, `"`) {
			in.Params = append(in.Params, httpsignatures.Param{Name: name, Value: strings.Trim(raw, `"`)})
		} else {
			n, _ := strconv.ParseInt(raw, 10, 64)
			in.Params = append(in.Params, httpsignatures.Param{Name: name, Value: n})
		}
	}
	return in
}

func TestHTTPSignatures(t *testing.T) {
	v := load(t).HTTPSignatures
	if len(v.RFCExamples) == 0 || len(v.Components) == 0 || len(v.Profile) == 0 || len(v.ProfileVerify.Cases) == 0 {
		t.Fatal("no vectors")
	}
	var all signatures.Keys
	key := func(id string) signatures.Key {
		k := v.Keys[id]
		out := signatures.Key{ID: id, Algorithm: k.Alg, PrivateKeyPEM: k.PrivateKey, PublicKeyPEM: k.PublicKey}
		if k.Secret != "" {
			out.Secret, _ = base64.StdEncoding.DecodeString(k.Secret)
		}
		return out
	}
	for id := range v.Keys {
		all = append(all, key(id))
	}
	catalog := signatures.NewCatalog()
	msg := func(m rawMessage) httpsignatures.Message {
		return httpsignatures.Message{Method: m.Method, TargetURI: m.URL, Status: m.Status, Headers: m.Headers}
	}

	for _, c := range v.RFCExamples {
		m, in, k := msg(v.Messages[c.Message]), parseInput(c.Label, c.SignatureInput), key(c.Keyid)
		base, err := httpsignatures.SignatureBase(m, in)
		if err != nil || base != c.SignatureBase {
			t.Errorf("%s: base %q (%v), want %q", c.Label, base, err, c.SignatureBase)
			continue
		}
		sig, _ := base64.StdEncoding.DecodeString(c.Signature[len(c.Label)+2 : len(c.Signature)-1])
		if !catalog[k.Algorithm].Verify([]byte(base), sig, k) {
			t.Errorf("%s: the RFC signature does not verify", c.Label)
		}
		if signed, err := (httpsignatures.Signer{Algorithms: catalog}).Sign(m, in, k); err != nil {
			t.Errorf("%s: %v", c.Label, err)
		} else if c.Deterministic && signed.Signature != c.Signature {
			t.Errorf("%s: signature %s, want %s", c.Label, signed.Signature, c.Signature)
		} else if !c.Deterministic {
			s, _ := base64.StdEncoding.DecodeString(signed.Signature[len(c.Label)+2 : len(signed.Signature)-1])
			if !catalog[k.Algorithm].Verify([]byte(base), s, k) {
				t.Errorf("%s: our signature does not verify", c.Label)
			}
		}
	}

	for _, c := range v.Components {
		got, err := httpsignatures.ComponentValue(msg(c.Message), c.Component)
		var herr *httpsignatures.Error
		if c.Fails && !errors.As(err, &herr) {
			t.Errorf("%s on %s: want an error, got %q", c.Component, c.Message.URL, got)
		} else if !c.Fails && (err != nil || got != c.Value) {
			t.Errorf("%s on %s: got %q (%v), want %q", c.Component, c.Message.URL, got, err, c.Value)
		}
	}

	signer := webhooks.HTTPSigner{Signer: httpsignatures.Signer{Algorithms: catalog}}
	for _, c := range v.Profile {
		hs, err := signer.Sign(webhooks.Outgoing{ID: c.WebhookID, Timestamp: time.Unix(c.Created, 0), URL: c.URL, Body: []byte(c.Body)}, key(c.Keyid))
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]string{}
		for _, h := range hs {
			got[h[0]] = h[1]
		}
		for name, want := range c.Headers {
			if name != "content-type" && got[name] != want {
				t.Errorf("profile %s: %s = %q, want %q", c.Keyid, name, got[name], want)
			}
		}
	}

	vf := webhooks.HTTPVerifier{Verifier: httpsignatures.Verifier{Algorithms: catalog, Now: at(v.ProfileVerify.Now)}, Keys: all}
	for _, c := range v.ProfileVerify.Cases {
		r := c.Request
		err := vf.Verify(context.Background(), webhooks.Incoming{Method: r.Method, URL: r.URL, Headers: headers(r.Headers), Body: []byte(r.Body)}, nil)
		if got := codeOf(t, err); got != c.Fails {
			t.Errorf("profile verify %s: got %q, want %q", c.Reason, got, c.Fails)
		}
	}
}

func TestContentDigests(t *testing.T) {
	for _, c := range load(t).ContentDigests {
		got, err := httpsignatures.ContentDigest(c.Algorithm, []byte(c.Body))
		if err != nil || got != c.Value || !httpsignatures.ContentDigestMatches(c.Value, []byte(c.Body)) || httpsignatures.ContentDigestMatches(c.Value, []byte(c.Body+" ")) {
			t.Errorf("%s: %q (%v), want %q", c.Algorithm, got, err, c.Value)
		}
	}
}

func TestDeliveryVectors(t *testing.T) {
	d := load(t).Delivery
	if len(webhooks.DefaultSchedule) != d.MaxAttempts {
		t.Fatalf("schedule has %d attempts", len(webhooks.DefaultSchedule))
	}
	for i, s := range d.ScheduleSeconds {
		if webhooks.DefaultSchedule[i] != time.Duration(s)*time.Second {
			t.Errorf("schedule[%d] = %v", i, webhooks.DefaultSchedule[i])
		}
	}
	var p webhooks.RetryPolicy
	for _, c := range d.Outcomes {
		status := 0
		if c.Status != nil {
			status = *c.Status
		}
		if got := p.Classify(status); string(got) != c.Outcome {
			t.Errorf("%d: %s, want %s", status, got, c.Outcome)
		}
	}
	for _, c := range d.NextAttempt {
		got, ok := p.NextDelay(c.FailedAttempt, c.RetryAfter, time.Unix(c.FailedAt, 0))
		if c.DelaySeconds == nil {
			if ok {
				t.Errorf("after %d: %v, want none", c.FailedAttempt, got)
			}
		} else if !ok || got != time.Duration(*c.DelaySeconds)*time.Second {
			t.Errorf("after %d (%q): %v, want %ds", c.FailedAttempt, c.RetryAfter, got, *c.DelaySeconds)
		}
	}
	body, _ := webhooks.Payload(webhooks.Event{Type: "orders.order-paid", Version: 1, OccurredAt: time.Date(2026, 12, 17, 13, 5, 0, 0, time.UTC), Data: map[string]string{"orderId": "42"}})
	if string(body) != `{"type":"orders.order-paid","version":1,"timestamp":"2026-12-17T13:05:00Z","data":{"orderId":"42"}}` {
		t.Error(string(body))
	}
}
