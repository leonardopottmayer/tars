package realtime_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/realtime"
	"github.com/leonardopottmayer/tars/go/web"
)

type conn struct {
	ID, Tenant, User string
	Groups           []string
}

type vectors struct {
	SSE struct {
		Open, Heartbeat string
		Messages        []struct {
			Reason  string
			Message realtime.Message
			Frame   string
		}
	} `json:"sse"`
	Targets struct {
		Connections []conn
		Cases       []struct {
			Target    realtime.Target
			Delivered []string
		}
	}
	Replay struct {
		Kept       []realtime.Envelope
		Connection conn
		Cases      []struct {
			Reason      string
			LastEventID string `json:"lastEventId"`
			Sends       []string
			Reset       *string
			Kept        *[]realtime.Envelope
		}
	}
	ClientMessages struct {
		Handles []string
		Cases   []struct {
			Text    string
			Request json.RawMessage
			Fails   string
		}
	}
	Backplane []struct {
		Target  realtime.Target
		Message realtime.Message
		Text    string
	}
}

func TestConformance(t *testing.T) {
	var v vectors
	conformance.Load(t, "realtime", &v)
	if realtime.SSEOpen(3*time.Second) != v.SSE.Open || realtime.SSEHeartbeat != v.SSE.Heartbeat {
		t.Error("sse open or heartbeat")
	}
	for _, c := range v.SSE.Messages {
		if c.Message.Type == realtime.ResetType {
			continue // checked through the replay cases
		}
		if got := realtime.SSEFrame(c.Message); got != c.Frame {
			t.Errorf("%s: %q", c.Reason, got)
		}
	}

	hub := &realtime.Hub{}
	byID := map[string]*realtime.Connection{}
	for _, c := range v.Targets.Connections {
		connection, _ := hub.Connect(c.Tenant, c.User, func(realtime.Message) {})
		for _, g := range c.Groups {
			connection.Join(g)
		}
		byID[c.ID] = connection
	}
	for _, c := range v.Targets.Cases {
		target := c.Target
		if target.Connection != "" {
			target.Connection = byID[target.Connection].ID
		}
		var got []string
		for _, id := range []string{"c1", "c2", "c3"} {
			if target.Matches(byID[id]) {
				got = append(got, id)
			}
		}
		if !slices.Equal(got, c.Delivered) && !(len(got) == 0 && len(c.Delivered) == 0) {
			t.Errorf("target %+v: %v", c.Target, got)
		}
	}

	for _, c := range v.Replay.Cases {
		hub := &realtime.Hub{}
		kept := v.Replay.Kept
		if c.Kept != nil {
			kept = *c.Kept
		}
		for _, e := range kept {
			hub.Deliver(e)
		}
		rc := v.Replay.Connection
		connection, _ := hub.Connect(rc.Tenant, rc.User, func(realtime.Message) {})
		messages, reset, newest := hub.ReplayFor(connection, c.LastEventID)
		if c.Reset != nil {
			if !reset || newest != *c.Reset {
				t.Errorf("replay %s: reset %v %q", c.Reason, reset, newest)
			}
			frame := realtime.SSEResetFrame(newest, time.Date(2026, 12, 17, 13, 6, 0, 0, time.UTC))
			if !strings.HasPrefix(frame, "id: "+newest+"\nevent: tars.reset\ndata: {\"id\":") || !strings.HasSuffix(frame, `"data":null}`+"\n\n") {
				t.Errorf("reset frame %q", frame)
			}
			continue
		}
		var ids []string
		for _, m := range messages {
			ids = append(ids, m.ID)
		}
		if reset || !slices.Equal(ids, c.Sends) && !(len(ids) == 0 && len(c.Sends) == 0) {
			t.Errorf("replay %s: %v", c.Reason, ids)
		}
	}

	handlers := map[string]realtime.Handler{}
	var got json.RawMessage
	for _, h := range v.ClientMessages.Handles {
		handlers[h] = func(_ context.Context, r realtime.Request, _ *realtime.Connection) (any, error) {
			got, _ = json.Marshal(r)
			return nil, nil
		}
	}
	hub = &realtime.Hub{Handlers: handlers}
	connection, _ := hub.Connect("", "", func(realtime.Message) {})
	for _, c := range v.ClientMessages.Cases {
		got = nil
		reply := hub.Handle(context.Background(), []byte(c.Text), connection)
		if c.Fails != "" {
			if !strings.Contains(string(reply), `"code":"`+c.Fails+`"`) || !strings.HasPrefix(string(reply), `{"type":"tars.error"`) {
				t.Errorf("%s: %s", c.Text, reply)
			}
			continue
		}
		if !jsonEqual(got, c.Request) {
			t.Errorf("%s: %s", c.Text, got)
		}
	}

	for _, c := range v.Backplane {
		if got := string(realtime.BackplaneJSON(realtime.Envelope{Target: c.Target, Message: c.Message})); got != c.Text {
			t.Errorf("backplane: %s", got)
		}
	}
}

func jsonEqual(a, b []byte) bool {
	var x, y any
	_ = json.Unmarshal(a, &x)
	_ = json.Unmarshal(b, &y)
	ja, _ := json.Marshal(x)
	jb, _ := json.Marshal(y)
	return string(ja) == string(jb)
}

func TestTransports(t *testing.T) {
	hub := &realtime.Hub{AllowAnonymous: true, Heartbeat: 50 * time.Millisecond, Handlers: map[string]realtime.Handler{
		"chat.send-message": func(_ context.Context, r realtime.Request, c *realtime.Connection) (any, error) {
			c.Join("room-1")
			return map[string]string{"messageId": "88"}, nil
		},
	}}
	mux := http.NewServeMux()
	mux.Handle("GET /events", hub.SSE(web.Options{}))
	mux.Handle("GET /ws", hub.WebSocket(web.Options{}))
	srv := httptest.NewServer(mux)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// SSE: open, a message, a heartbeat.
	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil || res.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatal(err)
	}
	r := bufio.NewReader(res.Body)
	if line, _ := r.ReadString('\n'); line != "retry: 3000\n" {
		t.Fatal(line)
	}
	r.ReadString('\n')
	if _, err := hub.Publish(ctx, realtime.Target{}, "orders.order-paid", map[string]string{"orderId": "42"}, 0); err != nil {
		t.Fatal(err)
	}
	frame := ""
	for !strings.HasSuffix(frame, "\n\n") || strings.HasPrefix(frame, ":") {
		if strings.HasPrefix(frame, ":") && strings.HasSuffix(frame, "\n\n") {
			frame = ""
		}
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		frame += line
	}
	if !strings.Contains(frame, "event: orders.order-paid\n") || !strings.Contains(frame, `"data":{"orderId":"42"}`) {
		t.Fatal(frame)
	}

	// WebSocket: a request answered with tars.ack, then a message to the group it joined.
	ws, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws", &websocket.DialOptions{Subprotocols: []string{"tars.v1"}})
	if err != nil || resp.Header.Get("Sec-WebSocket-Protocol") != "tars.v1" {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	ws.Write(ctx, websocket.MessageText, []byte(`{"type":"chat.send-message","id":"c-17","data":{"text":"hi"}}`))
	if _, b, _ := ws.Read(ctx); string(b) != `{"type":"tars.ack","replyTo":"c-17","data":{"messageId":"88"}}` {
		t.Fatal(string(b))
	}
	hub.Publish(ctx, realtime.Target{Group: "room-1"}, "chat.message-sent", "oi", 0)
	if _, b, _ := ws.Read(ctx); !strings.Contains(string(b), `"type":"chat.message-sent"`) {
		t.Fatal(string(b))
	}
	ws.Write(ctx, websocket.MessageText, []byte(`{"type":"tars.ack","id":"x"}`))
	if _, b, _ := ws.Read(ctx); !strings.Contains(string(b), `"replyTo":"x"`) || !strings.Contains(string(b), "Tars.Realtime.UnknownMessage") {
		t.Fatal(string(b))
	}
	ws.Write(ctx, websocket.MessageBinary, []byte{1})
	if _, _, err := ws.Read(ctx); websocket.CloseStatus(err) != websocket.StatusUnsupportedData {
		t.Fatal(err)
	}

	// Another subprotocol is refused before the upgrade.
	if _, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws", &websocket.DialOptions{Subprotocols: []string{"other"}}); err == nil || resp.StatusCode != 400 {
		t.Fatal(err)
	}
	// Anonymous connections are refused unless allowed.
	strict := &realtime.Hub{}
	rec := httptest.NewRecorder()
	strict.SSE(web.Options{}).ServeHTTP(rec, httptest.NewRequest("GET", "/events", nil))
	if rec.Code != 401 {
		t.Fatal(rec.Code)
	}
}
