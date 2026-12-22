package messaging_test

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/messaging"
)

func TestEventNames(t *testing.T) {
	var v struct {
		Cases []struct {
			Name  string
			Valid bool
		}
	}
	conformance.Load(t, "event-names", &v)
	for _, c := range v.Cases {
		if messaging.IsEventName(c.Name) != c.Valid {
			t.Errorf("%q want %v", c.Name, c.Valid)
		}
	}
}

func TestRoutingKeys(t *testing.T) {
	var v struct {
		Cases []struct {
			Name   string
			Suffix *string
			Key    string
			Error  bool
		}
	}
	conformance.Load(t, "routing-keys", &v)
	for _, c := range v.Cases {
		k, err := messaging.RoutingKey(c.Name, c.Suffix)
		if c.Error != (err != nil) || (!c.Error && k != c.Key) {
			t.Errorf("%s + %v: %q %v", c.Name, c.Suffix, k, err)
		}
	}
}

type vectorEvent struct {
	ID, Name, Source string
	Version          int
	OccurredAt       time.Time
	CorrelationID    *string
	TenantKey        *string
	RoutingKey       string
	Headers          map[string]string
	Data             json.RawMessage
}

func (v vectorEvent) envelope() messaging.Envelope {
	deref := func(s *string) string {
		if s == nil {
			return ""
		}
		return *s
	}
	return messaging.Envelope{ID: v.ID, Name: v.Name, Version: v.Version, OccurredAt: v.OccurredAt, Source: v.Source,
		CorrelationID: deref(v.CorrelationID), TenantKey: deref(v.TenantKey), RoutingKey: v.RoutingKey, Headers: v.Headers, Data: v.Data}
}

// sameJSON compares two JSON values, times by instant.
func sameJSON(t *testing.T, title string, got []byte, want json.RawMessage, timeField string) {
	var g, w map[string]any
	_ = json.Unmarshal(got, &g)
	_ = json.Unmarshal(want, &w)
	gt, _ := time.Parse(time.RFC3339Nano, g[timeField].(string))
	wt, _ := time.Parse(time.RFC3339Nano, w[timeField].(string))
	if !gt.Equal(wt) {
		t.Errorf("%s: time %v vs %v", title, gt, wt)
	}
	delete(g, timeField)
	delete(w, timeField)
	if !reflect.DeepEqual(g, w) {
		t.Errorf("%s:\n got %v\nwant %v", title, g, w)
	}
}

func sameEnvelope(t *testing.T, title string, got, want messaging.Envelope) {
	if !got.OccurredAt.Equal(want.OccurredAt) {
		t.Errorf("%s: occurredAt %v vs %v", title, got.OccurredAt, want.OccurredAt)
	}
	var gd, wd any
	_ = json.Unmarshal(got.Data, &gd)
	_ = json.Unmarshal(want.Data, &wd)
	got.OccurredAt, want.OccurredAt, got.Data, want.Data = time.Time{}, time.Time{}, nil, nil
	if !reflect.DeepEqual(got, want) || !reflect.DeepEqual(gd, wd) {
		t.Errorf("%s: read\n got %+v\nwant %+v", title, got, want)
	}
}

func TestEnvelopes(t *testing.T) {
	var v struct {
		Cases []struct {
			Title       string
			Event       vectorEvent
			CloudEvents json.RawMessage
			Tars        json.RawMessage
		}
	}
	conformance.Load(t, "event-envelopes", &v)
	for _, c := range v.Cases {
		e := c.Event.envelope()
		got, err := messaging.TarsFormat.Write(e)
		if err != nil {
			t.Fatal(err)
		}
		sameJSON(t, "tars "+c.Title, got, c.Tars, "occurredAt")
		read, err := messaging.TarsFormat.Read(c.Tars)
		if err != nil {
			t.Fatal(err)
		}
		sameEnvelope(t, "tars "+c.Title, read, e)

		got, err = messaging.CloudEventsFormat.Write(e)
		if err != nil {
			t.Fatal(err)
		}
		sameJSON(t, "cloudevents "+c.Title, got, c.CloudEvents, "time")
		read, err = messaging.CloudEventsFormat.Read(c.CloudEvents)
		if err != nil {
			t.Fatal(err)
		}
		sameEnvelope(t, "cloudevents "+c.Title, read, e)
	}
}
