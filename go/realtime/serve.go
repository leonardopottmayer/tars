package realtime

import (
	"context"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"github.com/leonardopottmayer/tars/go/web"
)

// open checks the caller (mount usercontext and multitenancy before) and the token's expiry.
func (h *Hub) open(w http.ResponseWriter, r *http.Request, o web.Options) (tenant, user string, expires time.Time, ok bool) {
	if err := h.init(); err != nil {
		o.WriteError(w, r, err)
		return "", "", time.Time{}, false
	}
	u := usercontext.From(r.Context())
	if u == nil && !h.AllowAnonymous {
		o.WriteError(w, r, core.NewUnauthorized(core.CodeUnauthorized, "Sign in to open a realtime connection."))
		return "", "", time.Time{}, false
	}
	if u != nil {
		user = u.ID
		if exp, isNumber := u.Claims["exp"].(float64); isNumber {
			expires = time.Unix(int64(exp), 0)
		}
	}
	return multitenancy.KeyOf(r.Context()), user, expires, true
}

func untilExpiry(expires time.Time) <-chan time.Time {
	if expires.IsZero() {
		return nil
	}
	return time.After(time.Until(expires))
}

// SSE serves the event stream: retry, replay from Last-Event-ID, messages, heartbeats; it ends when the token
// expires or the client falls behind.
func (h *Hub) SSE(o web.Options) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tenant, user, expires, ok := h.open(w, r, o)
		if !ok {
			return
		}
		rc := http.NewResponseController(w)
		q := newQueue(h.MaxQueued)
		c, closeConn := h.Connect(tenant, user, q.send)
		defer closeConn()
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		write := func(s string) bool {
			if _, err := io.WriteString(w, s); err != nil {
				return false
			}
			return rc.Flush() == nil
		}
		if !write(SSEOpen(h.Retry)) {
			return
		}
		if last := r.Header.Get("Last-Event-ID"); last != "" {
			messages, reset, newest := h.ReplayFor(c, last)
			if reset && !write(SSEResetFrame(newest, h.Now())) {
				return
			}
			for _, m := range messages {
				if !write(SSEFrame(m)) {
					return
				}
			}
		}
		heartbeat := time.NewTimer(h.Heartbeat)
		defer heartbeat.Stop()
		expired := untilExpiry(expires)
		for {
			select {
			case <-r.Context().Done():
				return
			case <-expired:
				return
			case <-q.full:
				return
			case m := <-q.ch:
				if !write(SSEFrame(m)) {
					return
				}
				heartbeat.Reset(h.Heartbeat)
			case <-heartbeat.C:
				if !write(SSEHeartbeat) {
					return
				}
				heartbeat.Reset(h.Heartbeat)
			}
		}
	})
}

// WebSocket serves the tars.v1 subprotocol: messages out, client requests in with tars.ack and tars.error, pings,
// and the close codes of spec/realtime.md.
func (h *Hub) WebSocket(o web.Options) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if offered := r.Header.Values("Sec-WebSocket-Protocol"); len(offered) > 0 {
			found := false
			for _, v := range offered {
				for _, p := range strings.Split(v, ",") {
					found = found || strings.TrimSpace(p) == Subprotocol
				}
			}
			if !found {
				o.WriteError(w, r, core.NewValidation(nil, core.CodeValidation, "The WebSocket subprotocol must be tars.v1."))
				return
			}
		}
		tenant, user, expires, ok := h.open(w, r, o)
		if !ok {
			return
		}
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{Subprotocol}, InsecureSkipVerify: true})
		if err != nil {
			return
		}
		ws.SetReadLimit(h.MaxMessageBytes)
		ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
		defer cancel()
		q := newQueue(h.MaxQueued)
		c, closeConn := h.Connect(tenant, user, q.send)
		defer closeConn()

		replies := make(chan []byte, 16)
		go func() { // reader
			defer cancel()
			for {
				typ, data, err := ws.Read(ctx)
				if err != nil {
					return // a message over the limit is closed with 1009 by the library
				}
				if typ == websocket.MessageBinary {
					ws.Close(websocket.StatusUnsupportedData, "binary frames are not accepted")
					return
				}
				if reply := h.Handle(ctx, data, c); reply != nil {
					select {
					case replies <- reply:
					case <-ctx.Done():
						return
					}
				}
			}
		}()

		go func() { // a peer that doesn't answer within two ping intervals is closed
			ping := time.NewTicker(h.Heartbeat)
			defer ping.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ping.C:
					pctx, done := context.WithTimeout(ctx, 2*h.Heartbeat)
					err := ws.Ping(pctx)
					done()
					if err != nil && ctx.Err() == nil {
						ws.Close(websocket.StatusPolicyViolation, "no pong")
						cancel()
						return
					}
				}
			}
		}()

		expired := untilExpiry(expires)
		send := func(b []byte) bool {
			wctx, done := context.WithTimeout(ctx, h.Heartbeat)
			defer done()
			return ws.Write(wctx, websocket.MessageText, b) == nil
		}
		for {
			select {
			case <-ctx.Done():
				ws.CloseNow()
				return
			case <-expired:
				ws.Close(4401, "the access token expired")
				return
			case <-q.full:
				ws.Close(websocket.StatusTryAgainLater, "the connection fell behind")
				return
			case m := <-q.ch:
				if !send(m.JSON()) {
					return
				}
			case reply := <-replies:
				if !send(reply) {
					return
				}
			}
		}
	})
}
