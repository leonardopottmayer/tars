// Package messaging publishes and consumes integration events as spec/events.md says: names and versions chosen by
// hand, routing keys, the Tars envelope and CloudEvents formats chosen by content-type, retries and dead letters,
// with the correlation id and the tenant carried on every event.
package messaging

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

var eventName = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$`)

// IsEventName reports whether name is two or more "." segments of lowercase words joined by "-".
func IsEventName(name string) bool { return eventName.MatchString(name) }

// Definition is an event's identity on the wire.
type Definition struct {
	Name    string
	Version int
	Keyed   bool   // a keyed event names who it is for with a routing suffix
	Format  Format // overrides the bus's default format for this event
	// Schema is the JSON Schema of the payload, for the AsyncAPI document; optional.
	Schema map[string]any
}

// Event declares an event whose payload is a T.
type Event[T any] struct{ Definition }

// NewEvent declares an event. The name is chosen by hand, never derived from a type, so moving code never moves it.
func NewEvent[T any](d Definition) (Event[T], error) {
	if !IsEventName(d.Name) {
		return Event[T]{}, fmt.Errorf("messaging: %q is not a valid event name (spec/events.md)", d.Name)
	}
	if d.Version == 0 {
		d.Version = 1
	}
	if d.Version < 1 {
		return Event[T]{}, fmt.Errorf("messaging: the version of %s must be from 1", d.Name)
	}
	return Event[T]{d}, nil
}

// MustEvent is NewEvent that panics, for package-level declarations.
func MustEvent[T any](d Definition) Event[T] {
	e, err := NewEvent[T](d)
	if err != nil {
		panic(err)
	}
	return e
}

// RoutingKey is the key an event is published with: its name, or name.suffix for a keyed event. The suffix is
// trimmed of dots and can't be empty or hold a wildcard. A nil suffix is a broadcast event.
func RoutingKey(name string, suffix *string) (string, error) {
	if suffix == nil {
		return name, nil
	}
	trimmed := strings.Trim(strings.TrimSpace(*suffix), ".")
	if trimmed == "" {
		return "", fmt.Errorf("messaging: a keyed event (%s) needs a routing suffix", name)
	}
	if strings.ContainsAny(trimmed, "*# \t\n") {
		return "", fmt.Errorf("messaging: a published routing key can't hold *, # or spaces: %q", *suffix)
	}
	return name + "." + trimmed, nil
}

// MatchesTopic reports whether key matches the AMQP topic pattern: * is exactly one segment, # zero or more.
func MatchesTopic(pattern, key string) bool {
	return matchTopic(strings.Split(pattern, "."), strings.Split(key, "."))
}

func matchTopic(p, k []string) bool {
	if len(p) == 0 {
		return len(k) == 0
	}
	if p[0] == "#" {
		return matchTopic(p[1:], k) || (len(k) > 0 && matchTopic(p, k[1:]))
	}
	return len(k) > 0 && (p[0] == "*" || p[0] == k[0]) && matchTopic(p[1:], k[1:])
}

// ErrKeyedNotSupported is returned when a broker that can't filter by key meets a keyed event.
var ErrKeyedNotSupported = errors.New("messaging: this broker can't route keyed events (spec/events.md)")
