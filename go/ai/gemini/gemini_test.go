package gemini_test

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/leonardopottmayer/tars/go/ai"
	"github.com/leonardopottmayer/tars/go/ai/gemini"
)

func TestRequest(t *testing.T) {
	temp := 0.0
	got, _ := json.Marshal(gemini.Request(ai.ChatRequest{
		Model: "m",
		Messages: []ai.Message{
			ai.SystemMessage("be brief"),
			ai.UserMessage("hi", ai.Attachment{Data: []byte("x"), MimeType: "image/png"}),
			{Role: ai.RoleAssistant, ToolCalls: []ai.ToolCall{{Name: "a", Arguments: map[string]any{"n": 1}, Signature: "sig"}, {Name: "b"}}},
			ai.ToolMessage(`{"ok":true}`),
			ai.ToolMessage("plain"),
		},
		Tools:       []ai.ToolDefinition{{Name: "a", Description: "A", Parameters: map[string]any{"type": "object"}}},
		Temperature: &temp,
		Reasoning:   ai.Low,
	}))
	want := `{"contents":[{"role":"user","parts":[{"text":"hi"},{"inlineData":{"mimeType":"image/png","data":"eA=="}}]},` +
		`{"role":"model","parts":[{"functionCall":{"name":"a","args":{"n":1}},"thoughtSignature":"sig"},{"functionCall":{"name":"b"}}]},` +
		`{"role":"user","parts":[{"functionResponse":{"name":"a","response":{"result":{"ok":true}}}},{"functionResponse":{"name":"b","response":{"result":"plain"}}}]}],` +
		`"generationConfig":{"temperature":0,"thinkingConfig":{"thinkingLevel":"low"}},"systemInstruction":{"parts":[{"text":"be brief"}]},` +
		`"tools":[{"functionDeclarations":[{"description":"A","name":"a","parameters":{"type":"object"}}]}]}`
	if string(got) != want {
		t.Fatal(string(got))
	}
}

func TestChat(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("X-Goog-Api-Key") != "user-key" {
			t.Error("key", r.Header)
		}
		switch r.URL.Path {
		case "/v1beta/models/flaky:generateContent":
			if calls == 1 {
				w.Header().Set("Retry-After", "0")
				w.WriteHeader(503)
				return
			}
			fallthrough
		case "/v1beta/models/m:generateContent":
			fmt.Fprint(w, `{"candidates":[{"content":{"parts":[{"text":"Hel"},{"text":"lo"},{"functionCall":{"name":"f","args":{"x":"y"}},"thoughtSignature":"s"}]}}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2,"thoughtsTokenCount":1}}`)
		case "/v1beta/models/m:streamGenerateContent":
			fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hel\"}]}}]}\n\ndata: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"lo\"}]}}],\"usageMetadata\":{\"promptTokenCount\":3}}\n\n")
		default:
			w.WriteHeader(404)
			fmt.Fprint(w, `{"error":{"message":"no such model"}}`)
		}
	}))
	defer srv.Close()
	chat, err := gemini.NewChat(gemini.Options{BaseURL: srv.URL, APIKey: "server-key"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	c, err := chat.Complete(ctx, ai.ChatRequest{Model: "m", Messages: []ai.Message{ai.UserMessage("hi")}, APIKey: "user-key"})
	if err != nil || c.Message.Content != "Hello" || !reflect.DeepEqual(c.ToolCalls, []ai.ToolCall{{Name: "f", Arguments: map[string]any{"x": "y"}, Signature: "s"}}) ||
		c.Usage != (ai.Usage{PromptTokens: 3, CompletionTokens: 2, ThinkingTokens: 1}) {
		t.Fatal(c, err)
	}
	calls = 0
	if c, err := chat.Complete(ctx, ai.ChatRequest{Model: "flaky", APIKey: "user-key"}); err != nil || calls != 2 || c.Message.Content != "Hello" {
		t.Fatal("retry", calls, err)
	}
	_, err = chat.Complete(ctx, ai.ChatRequest{Model: "nope", APIKey: "user-key"})
	var e *ai.Error
	if !errors.As(err, &e) || !e.Permanent || e.Status != 404 || !strings.Contains(e.Message, "no such model") {
		t.Fatal(err)
	}
	deltas := ""
	var final *ai.Completion
	for u, err := range chat.Stream(ctx, ai.ChatRequest{Model: "m", APIKey: "user-key"}) {
		if err != nil {
			t.Fatal(err)
		}
		deltas += u.TextDelta
		if u.Completion != nil {
			final = u.Completion
		}
	}
	if deltas != "Hello" || final == nil || final.Message.Content != "Hello" || final.Usage.PromptTokens != 3 {
		t.Fatal(deltas, final)
	}
	noKey, _ := gemini.NewChat(gemini.Options{BaseURL: srv.URL})
	if _, err := noKey.Complete(ctx, ai.ChatRequest{Model: "m"}); !errors.As(err, &e) || !e.Permanent {
		t.Fatal(err)
	}
}

func TestSpeech(t *testing.T) {
	pcm := []byte{1, 0, 2, 0}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		text := body["contents"].([]any)[0].(map[string]any)["parts"].([]any)[0].(map[string]any)["text"]
		if text != "### DIRECTOR'S NOTES\ncalm\n\n#### TRANSCRIPT\nOi" {
			t.Error(text)
		}
		fmt.Fprintf(w, `{"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"audio/L16;codec=pcm;rate=16000","data":"%s"}}]}}]}`, base64.StdEncoding.EncodeToString(pcm))
	}))
	defer srv.Close()
	speech, _ := gemini.NewSpeech(gemini.Options{BaseURL: srv.URL, APIKey: "k"})
	a, err := speech.Synthesize(t.Context(), ai.SpeechRequest{Model: "tts", Text: "Oi", Voice: "Kore", Style: "calm", Language: "pt-BR"})
	if err != nil || a.MimeType != "audio/wav" || string(a.Data[:4]) != "RIFF" || len(a.Data) != 48 || gemini.SampleRate("audio/L16;rate=16000") != 16000 {
		t.Fatal(a, err)
	}
	if len(speech.Voices()) != 30 {
		t.Fatal(len(speech.Voices()))
	}
}
