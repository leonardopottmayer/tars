package telegram_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/telegram"
)

func TestClient(t *testing.T) {
	var last map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/botT0KEN/sendMessage":
			_ = json.NewDecoder(r.Body).Decode(&last)
			io.WriteString(w, `{"ok":true,"result":{"message_id":7,"date":1767225600,"chat":{"id":1,"type":"private"}}}`)
		case r.URL.Path == "/botT0KEN/sendVoice":
			f, _, err := r.FormFile("voice")
			if err != nil || r.FormValue("duration") != "3" {
				w.WriteHeader(400)
				return
			}
			b, _ := io.ReadAll(f)
			io.WriteString(w, `{"ok":true,"result":{"message_id":`+string(rune('0'+len(b)))+`,"date":1,"chat":{"id":1,"type":"private"}}}`)
		case r.URL.Path == "/botT0KEN/getUpdates":
			io.WriteString(w, `{"ok":true,"result":[{"update_id":5,"message":{"message_id":9,"date":1,"chat":{"id":1,"type":"private"},"from":{"id":2,"is_bot":false,"username":"ana"},"caption":"look","photo":[{"file_id":"small"},{"file_id":"big"}]}},{"update_id":6,"callback_query":{"id":"q","from":{"id":2},"data":"approve:1","message":{"message_id":7,"chat":{"id":1,"type":"private"}}}}]}`)
		case r.URL.Path == "/botT0KEN/getFile":
			io.WriteString(w, `{"ok":true,"result":{"file_path":"voice/1.ogg"}}`)
		case r.URL.Path == "/file/botT0KEN/voice/1.ogg":
			io.WriteString(w, "OGG")
		case r.URL.Path == "/botT0KEN/answerCallbackQuery":
			w.WriteHeader(429)
			io.WriteString(w, `{"ok":false,"error_code":429,"description":"Too Many Requests","parameters":{"retry_after":4}}`)
		default:
			w.WriteHeader(400)
			io.WriteString(w, `{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}`)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	c, err := telegram.New(telegram.Options{Token: "T0KEN", APIBaseURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	approve, _ := telegram.CallbackButton("Approve", "approve:1")
	link, _ := telegram.LinkButton("Open", "https://example.com/x")
	r, err := c.SendMessage(ctx, telegram.Message{ChatID: "1", Text: "hi", ParseMode: "HTML", ReplyToMessageID: 3, Keyboard: [][]telegram.Button{{approve, link}}})
	if err != nil || r.MessageID != 7 || r.SentAt.Unix() != 1767225600 {
		t.Fatal(r, err)
	}
	if b, _ := json.Marshal(last); !strings.Contains(string(b), `"inline_keyboard":[[{"callback_data":"approve:1","text":"Approve"},{"text":"Open","url":"https://example.com/x"}]]`) ||
		!strings.Contains(string(b), `"reply_parameters":{"message_id":3}`) {
		t.Fatal(string(b))
	}
	if r, err := c.SendVoice(ctx, telegram.Voice{ChatID: "1", Audio: []byte("OGG"), Duration: 2500 * time.Millisecond}); err != nil || r.MessageID != 3 {
		t.Fatal(r, err)
	}
	updates, err := c.GetUpdates(ctx, 0, time.Second)
	if err != nil || len(updates) != 2 || updates[0].Message.Text != "look" || updates[0].Message.Media.FileID != "big" ||
		updates[0].Message.Media.Kind != "photo" || updates[0].Message.From.Username != "ana" ||
		updates[1].CallbackQuery.Data != "approve:1" || updates[1].CallbackQuery.MessageID != 7 {
		t.Fatalf("%+v %v", updates, err)
	}
	if b, err := c.DownloadFile(ctx, "f"); err != nil || string(b) != "OGG" {
		t.Fatal(string(b), err)
	}
	var e *telegram.Error
	if err := c.AnswerCallbackQuery(ctx, "q", ""); !errors.As(err, &e) || e.Permanent || e.RetryAfter != 4*time.Second {
		t.Fatal(err)
	}
	if err := c.DeleteWebhook(ctx); !errors.As(err, &e) || !e.Permanent || strings.Contains(err.Error(), "T0KEN") {
		t.Fatal(err)
	}
	down, _ := telegram.New(telegram.Options{Token: "T0KEN", APIBaseURL: "http://127.0.0.1:1"})
	if _, err := down.SendMessage(ctx, telegram.Message{ChatID: "1", Text: "x"}); !errors.As(err, &e) || e.Permanent || strings.Contains(err.Error(), "T0KEN") {
		t.Fatal(err)
	}
}

func TestHelpers(t *testing.T) {
	if _, err := telegram.CallbackButton("x", strings.Repeat("é", 33)); err == nil {
		t.Error("66 bytes of callback data accepted")
	}
	if got := telegram.EscapeMarkdownV2("1.5 - [a](b)!"); got != `1\.5 \- \[a\]\(b\)\!` {
		t.Error(got)
	}
	if got := telegram.EscapeHTML("<a & b>"); got != "&lt;a &amp; b&gt;" {
		t.Error(got)
	}
	if c, a, ok := telegram.ParseCommand("  /Start@MyBot  hello there "); !ok || c != "start" || a != "hello there" {
		t.Error(c, a, ok)
	}
	if _, _, ok := telegram.ParseCommand("/"); ok {
		t.Error("/ is a command")
	}
	if !telegram.IsValidSecretToken("s", "s") || telegram.IsValidSecretToken("", "") || telegram.IsValidSecretToken("s", "t") {
		t.Error("secret token")
	}
	bots, err := telegram.NewBots(map[string]telegram.Options{"Default": {Token: "a"}, "alerts": {Token: "b"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := bots.Get(""); err != nil {
		t.Error(err)
	}
	if _, err := bots.Get("nope"); err == nil {
		t.Error("an unknown bot")
	}
}
