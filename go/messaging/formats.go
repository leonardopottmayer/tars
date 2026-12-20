package messaging

import (
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"time"
)

// Envelope is an event as Tars knows it, whatever the wire format.
type Envelope struct {
	ID            string
	Name          string
	Version       int
	OccurredAt    time.Time
	Source        string // {application}/{area}
	CorrelationID string
	TenantKey     string
	RoutingKey    string
	Headers       map[string]string
	Data          json.RawMessage
}

// Format writes and reads events; a consumer picks it by content-type.
type Format interface {
	ContentType() string
	Write(e Envelope) ([]byte, error)
	Read(body []byte) (Envelope, error)
}

// Times are written in UTC with as many fraction digits as they need.
func formatTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

type tarsWire struct {
	ID            string            `json:"id"`
	Name          string            `json:"name"`
	Version       int               `json:"version"`
	OccurredAt    string            `json:"occurredAt"`
	Source        string            `json:"source,omitempty"`
	CorrelationID string            `json:"correlationId,omitempty"`
	TenantKey     string            `json:"tenantKey,omitempty"`
	RoutingKey    string            `json:"routingKey,omitempty"`
	Headers       map[string]string `json:"headers"`
	Data          json.RawMessage   `json:"data"`
}

type tarsFormat struct{}

// TarsFormat is the Tars envelope, the default format; it mirrors the outbox row.
var TarsFormat Format = tarsFormat{}

func (tarsFormat) ContentType() string { return "application/vnd.tars.event+json" }

func (tarsFormat) Write(e Envelope) ([]byte, error) {
	h := e.Headers
	if h == nil {
		h = map[string]string{}
	}
	return json.Marshal(tarsWire{e.ID, e.Name, e.Version, formatTime(e.OccurredAt), e.Source, e.CorrelationID, e.TenantKey, e.RoutingKey, h, data(e.Data)})
}

func (tarsFormat) Read(body []byte) (Envelope, error) {
	var w tarsWire
	if err := json.Unmarshal(body, &w); err != nil {
		return Envelope{}, err
	}
	t, err := time.Parse(time.RFC3339Nano, w.OccurredAt)
	if err != nil {
		return Envelope{}, err
	}
	if w.Headers == nil {
		w.Headers = map[string]string{}
	}
	return Envelope{w.ID, w.Name, w.Version, t, w.Source, w.CorrelationID, w.TenantKey, w.RoutingKey, w.Headers, w.Data}, nil
}

func data(d json.RawMessage) json.RawMessage {
	if len(d) == 0 {
		return json.RawMessage("null")
	}
	return d
}

type cloudEventsFormat struct{}

// CloudEventsFormat is CloudEvents 1.0 in structured mode.
var CloudEventsFormat Format = cloudEventsFormat{}

var ceMembers = map[string]bool{"specversion": true, "id": true, "type": true, "source": true, "time": true,
	"datacontenttype": true, "eventversion": true, "correlationid": true, "tenantkey": true, "routingkey": true, "data": true}

var extensionName = regexp.MustCompile(`^[a-z0-9]+$`)

func (cloudEventsFormat) ContentType() string { return "application/cloudevents+json" }

func (cloudEventsFormat) Write(e Envelope) ([]byte, error) {
	m := map[string]any{"specversion": "1.0", "id": e.ID, "type": e.Name, "source": e.Source, "time": formatTime(e.OccurredAt),
		"datacontenttype": "application/json", "eventversion": e.Version, "data": data(e.Data)}
	for k, v := range map[string]string{"correlationid": e.CorrelationID, "tenantkey": e.TenantKey, "routingkey": e.RoutingKey} {
		if v != "" {
			m[k] = v
		}
	}
	for k, v := range e.Headers {
		if !extensionName.MatchString(k) || ceMembers[k] {
			return nil, fmt.Errorf("messaging: the header %q can't be a CloudEvents extension (lowercase letters and digits, not a reserved name)", k)
		}
		m[k] = v
	}
	return json.Marshal(m)
}

func (cloudEventsFormat) Read(body []byte) (Envelope, error) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(body, &m); err != nil {
		return Envelope{}, err
	}
	str := func(k string) string {
		var s string
		_ = json.Unmarshal(m[k], &s)
		return s
	}
	e := Envelope{ID: str("id"), Name: str("type"), Source: str("source"), CorrelationID: str("correlationid"),
		TenantKey: str("tenantkey"), RoutingKey: str("routingkey"), Data: m["data"], Version: 1, Headers: map[string]string{}}
	if v, ok := m["eventversion"]; ok {
		if err := json.Unmarshal(v, &e.Version); err != nil {
			return Envelope{}, fmt.Errorf("messaging: eventversion: %w", err)
		}
	}
	t, err := time.Parse(time.RFC3339Nano, str("time"))
	if err != nil {
		return Envelope{}, err
	}
	e.OccurredAt = t
	if e.RoutingKey == "" {
		e.RoutingKey = e.Name
	}
	for k, raw := range m {
		if ceMembers[k] {
			continue
		}
		var s string
		if json.Unmarshal(raw, &s) != nil {
			s = string(raw)
		}
		e.Headers[k] = s
	}
	return e, nil
}

// cloneHeaders copies h, never nil.
func cloneHeaders(h map[string]string) map[string]string {
	if h == nil {
		return map[string]string{}
	}
	return maps.Clone(h)
}
