// Package realtime pushes messages to clients over Server-Sent Events and WebSocket as spec/realtime.md says:
// targets by tenant, user, group and connection, replay on reconnect, client requests with tars.ack and tars.error,
// and a backplane (in memory or Redis pub/sub) shared with .NET and Node instances.
package realtime

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/core"
)

// Message is what a server pushes; the fields are written in this order.
type Message struct {
	ID        string          `json:"id"`
	Type      string          `json:"type"`
	Version   int             `json:"version"`
	Timestamp string          `json:"timestamp"`
	Data      json.RawMessage `json:"data"`
}

// Target says who receives a message: a connection matching every field set; the empty target reaches all.
type Target struct {
	Tenant     string `json:"tenant,omitempty"`
	User       string `json:"user,omitempty"`
	Group      string `json:"group,omitempty"`
	Connection string `json:"connection,omitempty"`
}

// Envelope is a message and its target, as the backplane carries it.
type Envelope struct {
	Target  Target  `json:"target"`
	Message Message `json:"message"`
}

// Request is a client's message to the application.
type Request struct {
	Type string          `json:"type"`
	ID   *string         `json:"id,omitempty"`
	Data json.RawMessage `json:"data,omitempty"` // absent: nil; null: "null"
}

// Constants of the contract.
const (
	Subprotocol        = "tars.v1"
	ResetType          = "tars.reset"
	SSEHeartbeat       = ": ping\n\n"
	CodeInvalidMessage = "Tars.Realtime.InvalidMessage"
	CodeUnknownMessage = "Tars.Realtime.UnknownMessage"
)

var typePattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$`)

// IsValidType: lowercase segments joined by dots, like orders.order-paid.
func IsValidType(t string) bool { return typePattern.MatchString(t) }

// IsReserved: the tars area belongs to the contract.
func IsReserved(t string) bool { return strings.HasPrefix(t, "tars.") }

// Timestamp is RFC 3339 in UTC, milliseconds only when not zero (as .NET and Node write it).
func Timestamp(t time.Time) string {
	s := t.UTC().Format("2006-01-02T15:04:05.000Z")
	return strings.Replace(s, ".000Z", "Z", 1)
}

// marshal writes compact JSON without HTML escaping, as JSON.stringify and System.Text.Json's relaxed encoder do.
func marshal(v any) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return bytes.TrimRight(b.Bytes(), "\n")
}

// JSON is the message as compact JSON on one line; nil data is null.
func (m Message) JSON() []byte {
	if m.Data == nil {
		m.Data = json.RawMessage("null")
	}
	return marshal(m)
}

// SSEFrame is the event stream frame of a message.
func SSEFrame(m Message) string {
	return "id: " + m.ID + "\nevent: " + m.Type + "\ndata: " + string(m.JSON()) + "\n\n"
}

// SSEOpen is the first frame: the client's reconnection delay.
func SSEOpen(retry time.Duration) string { return "retry: " + itoa(retry.Milliseconds()) + "\n\n" }

func itoa(n int64) string { return string(marshal(n)) }

// ResetMessage tells a reconnecting client it may have missed messages; its id is the newest kept (or a new one).
func ResetMessage(newestID string, now time.Time) Message {
	id := newestID
	if id == "" {
		id = uuid.NewString()
	}
	return Message{ID: id, Type: ResetType, Version: 1, Timestamp: Timestamp(now), Data: json.RawMessage("null")}
}

// SSEResetFrame: id: is the newest kept id, empty when none.
func SSEResetFrame(newestID string, now time.Time) string {
	return "id: " + newestID + "\nevent: " + ResetType + "\ndata: " + string(ResetMessage(newestID, now).JSON()) + "\n\n"
}

// BackplaneJSON is the Redis message of an envelope.
func BackplaneJSON(e Envelope) []byte {
	return []byte(`{"target":` + string(marshal(e.Target)) + `,"message":` + string(e.Message.JSON()) + `}`)
}

// ParseRequest reads a client's text frame, or fails with a 400 Tars.Realtime.InvalidMessage.
func ParseRequest(text []byte) (Request, error) {
	invalid := &core.Error{Type: core.Validation, Code: CodeInvalidMessage, Detail: "The message is not a valid realtime request."}
	var fields map[string]json.RawMessage
	if json.Unmarshal(text, &fields) != nil || fields == nil {
		return Request{}, invalid
	}
	var r Request
	if json.Unmarshal(fields["type"], &r.Type) != nil || !IsValidType(r.Type) {
		return Request{}, invalid
	}
	if raw, ok := fields["id"]; ok {
		var id string
		if json.Unmarshal(raw, &id) != nil {
			return Request{}, invalid
		}
		r.ID = &id
	}
	if raw, ok := fields["data"]; ok {
		r.Data = raw
	}
	return r, nil
}

// AckFrame answers a request with an id.
func AckFrame(replyTo string, data any) []byte {
	return marshal(struct {
		Type    string `json:"type"`
		ReplyTo string `json:"replyTo"`
		Data    any    `json:"data"`
	}{"tars.ack", replyTo, data})
}

// ErrorFrame answers a failed request: the Problem Details body without instance.
func ErrorFrame(replyTo *string, p core.Problem) []byte {
	p.Instance = ""
	return marshal(struct {
		Type    string       `json:"type"`
		ReplyTo *string      `json:"replyTo,omitempty"`
		Error   core.Problem `json:"error"`
	}{"tars.error", replyTo, p})
}
