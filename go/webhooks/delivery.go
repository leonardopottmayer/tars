package webhooks

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/leonardopottmayer/tars/go/dataprotection"
	"github.com/leonardopottmayer/tars/go/httpsignatures"
	"github.com/leonardopottmayer/tars/go/signatures"
)

// Scheme is how an endpoint's webhooks are signed.
type Scheme string

const (
	StandardWebhooks Scheme = "standard-webhooks"
	HTTPSignatures   Scheme = "http-signatures"
)

// Event is what is published to the endpoints that subscribe to its type.
type Event struct {
	ID         string
	Type       string
	Version    int
	OccurredAt time.Time
	Data       any
}

// Payload is the body every attempt sends: {type, version, timestamp, data}.
func Payload(e Event) ([]byte, error) {
	return json.Marshal(struct {
		Type      string `json:"type"`
		Version   int    `json:"version"`
		Timestamp string `json:"timestamp"`
		Data      any    `json:"data"`
	}{e.Type, e.Version, strings.Replace(e.OccurredAt.UTC().Format("2006-01-02T15:04:05.000Z"), ".000Z", "Z", 1), e.Data})
}

// Publisher writes an event for the endpoints of owner (empty: the application's own), in the caller's transaction.
type Publisher interface {
	Publish(ctx context.Context, e Event, owner string) error
}

// DeliveryEndpoint is what delivery needs of an endpoint.
type DeliveryEndpoint struct {
	ID, URL         string
	Scheme          Scheme
	ProtectedSecret string
	KeyID           string // RFC 9421
	Algorithm       string // RFC 9421
	Disabled        bool
	FailingSince    *time.Time
}

// Delivery is one leased message to one endpoint.
type Delivery struct {
	MessageID, WebhookID string
	Body                 []byte
	Attempts             int
	Endpoint             DeliveryEndpoint
}

// AttemptResult is what one attempt got: a status, or an error when nothing answered.
type AttemptResult struct {
	Status     int // 0: no answer
	RetryAfter string
	Error      string
}

// Sender makes one attempt.
type Sender func(ctx context.Context, d Delivery) (AttemptResult, error)

// HTTPSenderOptions configure HTTPSender.
type HTTPSenderOptions struct {
	Protector  *dataprotection.Protector
	Algorithms signatures.Catalog // default signatures.NewCatalog()
	Client     *http.Client       // default: 15 s timeout, no redirects
	Now        func() time.Time
}

// HTTPSender signs each delivery with its endpoint's scheme and POSTs it.
func HTTPSender(o HTTPSenderOptions) Sender {
	if o.Algorithms == nil {
		o.Algorithms = signatures.NewCatalog()
	}
	client := o.Client
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	signer := HTTPSigner{Signer: httpsignatures.Signer{Algorithms: o.Algorithms}}
	return func(ctx context.Context, d Delivery) (AttemptResult, error) {
		e := d.Endpoint
		secret, err := o.Protector.Unprotect(e.ProtectedSecret, ProtectionContext(e.ID))
		if err != nil {
			return AttemptResult{}, err
		}
		w := Outgoing{ID: d.WebhookID, Timestamp: nowOf(o.Now), URL: e.URL, Body: d.Body}
		var hs []Header
		if e.Scheme == HTTPSignatures {
			if e.KeyID == "" || e.Algorithm == "" {
				return AttemptResult{}, fmt.Errorf("webhooks: endpoint %s signs with RFC 9421 but has no key id or algorithm", e.ID)
			}
			key := signatures.Key{ID: e.KeyID, Algorithm: e.Algorithm}
			if strings.HasPrefix(secret, "-----BEGIN") {
				key.PrivateKeyPEM = secret
			} else if key.Secret, err = base64.StdEncoding.DecodeString(secret); err != nil {
				return AttemptResult{}, err
			}
			hs, err = signer.Sign(w, key)
		} else {
			hs, err = SignStandard(w, StandardKeys{Keys: strings.Fields(secret), EndpointID: e.ID})
		}
		if err != nil {
			return AttemptResult{}, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.URL, bytes.NewReader(d.Body))
		if err != nil {
			return AttemptResult{}, err
		}
		req.Header.Set("content-type", "application/json")
		for _, h := range hs {
			req.Header.Set(h[0], h[1])
		}
		res, err := client.Do(req)
		if err != nil {
			return AttemptResult{Error: err.Error()}, nil
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
		res.Body.Close()
		r := AttemptResult{Status: res.StatusCode}
		if res.StatusCode == 429 || res.StatusCode == 503 {
			r.RetryAfter = res.Header.Get("retry-after")
		}
		if res.StatusCode < 200 || res.StatusCode > 299 {
			r.Error = fmt.Sprintf("The endpoint answered %d.", res.StatusCode)
		}
		return r, nil
	}
}

// Outcome of an attempt.
type Outcome string

const (
	Delivered Outcome = "delivered"
	Retry     Outcome = "retry"
	Disable   Outcome = "disable"
)

// DefaultSchedule is the spec's delay before each attempt.
var DefaultSchedule = func() []time.Duration {
	var out []time.Duration
	for _, s := range []int{0, 5, 300, 1800, 7200, 18000, 36000, 50400, 72000, 86400} {
		out = append(out, time.Duration(s)*time.Second)
	}
	return out
}()

// RetryPolicy is the standard policy over a schedule (default DefaultSchedule).
type RetryPolicy struct{ Schedule []time.Duration }

// Classify: 2xx delivered, 410 disables the endpoint, anything else (no answer included) retries.
func (RetryPolicy) Classify(status int) Outcome {
	switch {
	case status >= 200 && status <= 299:
		return Delivered
	case status == 410:
		return Disable
	}
	return Retry
}

var httpDate = regexp.MustCompile(`^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$`)

// NextDelay is the delay after failedAttempt (1-based), or false when there is no next attempt; a longer Retry-After
// wins.
func (p RetryPolicy) NextDelay(failedAttempt int, retryAfter string, failedAt time.Time) (time.Duration, bool) {
	s := p.Schedule
	if s == nil {
		s = DefaultSchedule
	}
	if failedAttempt < 1 || failedAttempt >= len(s) {
		return 0, false
	}
	delay := s[failedAttempt]
	ra := strings.TrimSpace(retryAfter)
	var asked time.Duration
	if digits.MatchString(ra) {
		n, _ := strconv.ParseInt(ra, 10, 64)
		asked = time.Duration(n) * time.Second
	} else if httpDate.MatchString(ra) {
		if t, err := time.Parse(http.TimeFormat, ra); err == nil && t.Format(http.TimeFormat) == ra {
			asked = t.Sub(failedAt)
		}
	}
	return max(delay, asked), true
}

// DeliveryResult is what the store records of an attempt.
type DeliveryResult struct {
	MessageID, EndpointID string
	At                    time.Time
	Delivered             bool
	NextAttemptAt         *time.Time
	DisableEndpoint       bool
	Status                int
	Error                 string
}

// DeliveryStore leases due deliveries and records attempts.
type DeliveryStore interface {
	Lease(ctx context.Context, now, until time.Time, batch int) ([]Delivery, error)
	Record(ctx context.Context, results []DeliveryResult) error
	Purge(ctx context.Context, deliveredBefore time.Time, batch int) (int, error)
}

// DispatcherOptions configure a Dispatcher; zero values take the defaults.
type DispatcherOptions struct {
	Store                DeliveryStore
	Sender               Sender
	Policy               RetryPolicy
	MaxJitter            float64       // default 0.1
	DisableEndpointAfter time.Duration // default 5 days
	PollingInterval      time.Duration // default 5 s
	BatchSize            int           // default 50
	Lease                time.Duration // default 5 min
	Retention            time.Duration // default 7 days; negative keeps everything
	PurgeInterval        time.Duration // default 1 h
	PurgeBatchSize       int           // default 500
	OnError              func(error)
	Now                  func() time.Time
	Random               func() float64
}

// Dispatcher sends due deliveries and records the outcome.
type Dispatcher struct {
	o      DispatcherOptions
	stop   chan struct{}
	done   sync.WaitGroup
	mu     sync.Mutex
	active bool
}

// NewDispatcher fills in the defaults.
func NewDispatcher(o DispatcherOptions) *Dispatcher {
	if o.Store == nil || o.Sender == nil {
		panic("webhooks: a dispatcher needs a store and a sender")
	}
	def := func(d *time.Duration, v time.Duration) {
		if *d == 0 {
			*d = v
		}
	}
	if o.MaxJitter == 0 {
		o.MaxJitter = 0.1
	}
	def(&o.DisableEndpointAfter, 5*24*time.Hour)
	def(&o.PollingInterval, 5*time.Second)
	def(&o.Lease, 5*time.Minute)
	def(&o.Retention, 7*24*time.Hour)
	def(&o.PurgeInterval, time.Hour)
	if o.BatchSize == 0 {
		o.BatchSize = 50
	}
	if o.PurgeBatchSize == 0 {
		o.PurgeBatchSize = 500
	}
	if o.OnError == nil {
		o.OnError = func(error) {}
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Random == nil {
		o.Random = rand.Float64
	}
	return &Dispatcher{o: o}
}

func (d *Dispatcher) attempt(ctx context.Context, del Delivery) DeliveryResult {
	o, e := d.o, del.Endpoint
	if e.Disabled {
		return DeliveryResult{MessageID: del.MessageID, EndpointID: e.ID, At: o.Now(), Error: "The endpoint is disabled."}
	}
	res, err := o.Sender(ctx, del)
	if err != nil {
		o.OnError(err)
		res = AttemptResult{Error: err.Error()}
	}
	at := o.Now()
	r := DeliveryResult{MessageID: del.MessageID, EndpointID: e.ID, At: at, Status: res.Status}
	outcome := o.Policy.Classify(res.Status)
	if outcome == Delivered {
		r.Delivered = true
		return r
	}
	failingSince := at
	if e.FailingSince != nil {
		failingSince = *e.FailingSince
	}
	r.Error = res.Error
	r.DisableEndpoint = outcome == Disable || at.Sub(failingSince) >= o.DisableEndpointAfter
	if r.DisableEndpoint {
		o.OnError(fmt.Errorf("webhooks: endpoint %s is disabled (%s)", e.ID, outcome))
		return r
	}
	if delay, ok := o.Policy.NextDelay(del.Attempts+1, res.RetryAfter, at); ok {
		next := at.Add(delay + time.Duration(float64(delay)*o.Random()*o.MaxJitter))
		r.NextAttemptAt = &next
	}
	return r
}

// DispatchOnce sends one batch and returns how many deliveries it attempted.
func (d *Dispatcher) DispatchOnce(ctx context.Context) (int, error) {
	now := d.o.Now()
	leased, err := d.o.Store.Lease(ctx, now, now.Add(d.o.Lease), d.o.BatchSize)
	if err != nil || len(leased) == 0 {
		return 0, err
	}
	// ponytail: the whole batch at once, bounded by BatchSize; a per-endpoint limit when one receiver can't take it.
	results := make([]DeliveryResult, len(leased))
	var wg sync.WaitGroup
	for i, l := range leased {
		wg.Go(func() { results[i] = d.attempt(ctx, l) })
	}
	wg.Wait()
	return len(leased), d.o.Store.Record(ctx, results)
}

// PurgeOnce deletes one batch of delivered messages past the retention.
func (d *Dispatcher) PurgeOnce(ctx context.Context) (int, error) {
	if d.o.Retention < 0 {
		return 0, nil
	}
	return d.o.Store.Purge(ctx, d.o.Now().Add(-d.o.Retention), d.o.PurgeBatchSize)
}

// Start polls in the background until Stop.
func (d *Dispatcher) Start() {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.active {
		return
	}
	d.active, d.stop = true, make(chan struct{})
	stop := d.stop
	ctx, cancel := context.WithCancel(context.Background())
	d.done.Go(func() {
		defer cancel()
		nextPurge := d.o.Now().Add(d.o.PurgeInterval)
		for {
			n, err := d.DispatchOnce(ctx)
			if err != nil {
				d.o.OnError(err)
			}
			if !d.o.Now().Before(nextPurge) {
				for {
					p, err := d.PurgeOnce(ctx)
					if err != nil {
						d.o.OnError(err)
					}
					if err != nil || p < d.o.PurgeBatchSize {
						break
					}
				}
				nextPurge = d.o.Now().Add(d.o.PurgeInterval)
			}
			wait := d.o.PollingInterval
			if n >= d.o.BatchSize {
				wait = 0
			}
			select {
			case <-stop:
				return
			case <-time.After(wait):
			}
		}
	})
}

// Stop ends the polling and waits for the pass in flight.
func (d *Dispatcher) Stop() {
	d.mu.Lock()
	if !d.active {
		d.mu.Unlock()
		return
	}
	d.active = false
	close(d.stop)
	d.mu.Unlock()
	d.done.Wait()
}
