// Package gemini is the Gemini adapter of the ai ports: chat with tool calling over generateContent and text to
// speech over the speech models, on the REST API with net/http (no SDK).
package gemini

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/leonardopottmayer/tars/go/ai"
)

// Provider is the name both clients register under in ai.Providers.
const Provider = "gemini"

// Options configure the clients.
type Options struct {
	// APIKey is used when a request carries none; leave it empty when every user brings their own.
	APIKey string
	// BaseURL defaults to https://generativelanguage.googleapis.com/.
	BaseURL string
	// RequestTimeout is the wait for the response to start. Default 100 seconds.
	RequestTimeout time.Duration
	// MaxRetries of a transient failure (429, 5xx, network), with exponential backoff and jitter, honouring
	// Retry-After. Nil: 3; 0 turns them off.
	MaxRetries *int
	// RetryBaseDelay is the first backoff. Default 1 second.
	RetryBaseDelay time.Duration
	Client         *http.Client
}

// Validate fails fast on bad options.
func (o Options) Validate() error {
	if o.BaseURL != "" && !strings.HasPrefix(o.BaseURL, "http://") && !strings.HasPrefix(o.BaseURL, "https://") {
		return errors.New("gemini: BaseURL must be an http or https URL")
	}
	if o.RequestTimeout < 0 || o.RetryBaseDelay < 0 || (o.MaxRetries != nil && *o.MaxRetries < 0) {
		return errors.New("gemini: timeouts and retry settings must not be negative")
	}
	return nil
}

type transport struct {
	key, base string
	timeout   time.Duration
	retries   int
	delay     time.Duration
	client    *http.Client
}

func newTransport(o Options) (*transport, error) {
	if err := o.Validate(); err != nil {
		return nil, err
	}
	t := &transport{key: o.APIKey, base: strings.TrimRight(o.BaseURL, "/"), timeout: o.RequestTimeout, retries: 3, delay: o.RetryBaseDelay, client: o.Client}
	if t.base == "" {
		t.base = "https://generativelanguage.googleapis.com"
	}
	if t.timeout == 0 {
		t.timeout = 100 * time.Second
	}
	if o.MaxRetries != nil {
		t.retries = *o.MaxRetries
	}
	if o.RetryBaseDelay == 0 {
		t.delay = time.Second
	}
	if t.client == nil {
		t.client = http.DefaultClient
	}
	return t, nil
}

// permanent: bad request, key, permission, model, method, size or content; retrying the same call can't fix them.
func permanent(status int) bool {
	switch status {
	case 400, 401, 403, 404, 405, 413, 422:
		return true
	}
	return false
}

func retried(status int) bool { return status == 408 || status == 429 || status >= 500 }

func (t *transport) backoff(attempt int, retryAfter string) time.Duration {
	if s, err := strconv.ParseFloat(retryAfter, 64); err == nil && retryAfter != "" {
		return time.Duration(s * float64(time.Second))
	}
	if d, err := http.ParseTime(retryAfter); err == nil {
		return max(0, time.Until(d))
	}
	return time.Duration(float64(t.delay) * float64(int(1)<<attempt) * (0.5 + rand.Float64()/2))
}

func wait(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// cancelOnClose cancels the request's deadline once the body is read, so the deadline covers the wait for the
// response to start, not a stream still being read.
type cancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c cancelOnClose) Close() error { c.cancel(); return c.ReadCloser.Close() }

// send posts to models/{model}:{method}; every failure is a classified *ai.Error.
func (t *transport) send(ctx context.Context, model, method string, body any, apiKey string) (io.ReadCloser, error) {
	key := apiKey
	if key == "" {
		key = t.key
	}
	if strings.TrimSpace(key) == "" {
		return nil, &ai.Error{Provider: Provider, Message: "No Gemini API key: set APIKey on the request or on the provider.", Permanent: true, Model: model}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	for attempt := 0; ; attempt++ {
		reqCtx, cancel := context.WithCancel(ctx)
		timer := time.AfterFunc(t.timeout, cancel)
		req, _ := http.NewRequestWithContext(reqCtx, http.MethodPost, t.base+"/v1beta/models/"+model+":"+method, bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Goog-Api-Key", key)
		res, err := t.client.Do(req)
		started := timer.Stop()
		if err != nil {
			cancel()
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if attempt < t.retries {
				if err := wait(ctx, t.backoff(attempt, "")); err != nil {
					return nil, err
				}
				continue
			}
			reason := err.Error()
			if !started {
				reason = "the request timed out"
			}
			return nil, &ai.Error{Provider: Provider, Message: "Could not reach the Gemini endpoint: " + reason, Model: model, Cause: err}
		}
		if res.StatusCode < 300 {
			return cancelOnClose{res.Body, cancel}, nil
		}
		text, _ := io.ReadAll(res.Body)
		res.Body.Close()
		cancel()
		if retried(res.StatusCode) && attempt < t.retries {
			if err := wait(ctx, t.backoff(attempt, res.Header.Get("Retry-After"))); err != nil {
				return nil, err
			}
			continue
		}
		detail := ""
		var envelope struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(text, &envelope) == nil && envelope.Error.Message != "" {
			detail = " " + envelope.Error.Message
		}
		return nil, &ai.Error{Provider: Provider, Message: fmt.Sprintf("Gemini returned %d.%s", res.StatusCode, detail),
			Permanent: permanent(res.StatusCode), Model: model, Status: res.StatusCode}
	}
}

func decode(body io.ReadCloser, model string) (*response, error) {
	defer body.Close()
	var r response
	if err := json.NewDecoder(body).Decode(&r); err != nil {
		return nil, &ai.Error{Provider: Provider, Message: "The Gemini response was not valid JSON.", Model: model, Cause: err}
	}
	return &r, nil
}

// events are the JSON of each server-sent event.
func events(body io.ReadCloser, model string) iter.Seq2[*response, error] {
	return func(yield func(*response, error) bool) {
		defer body.Close()
		s := bufio.NewScanner(body)
		s.Buffer(make([]byte, 64*1024), 64*1024*1024)
		for s.Scan() {
			line, ok := strings.CutPrefix(s.Text(), "data:")
			if !ok {
				continue
			}
			var r response
			if err := json.Unmarshal([]byte(strings.TrimSpace(line)), &r); err != nil {
				yield(nil, &ai.Error{Provider: Provider, Message: "A Gemini stream event was not valid JSON.", Model: model, Cause: err})
				return
			}
			if !yield(&r, nil) {
				return
			}
		}
		if err := s.Err(); err != nil {
			yield(nil, &ai.Error{Provider: Provider, Message: "The Gemini stream broke: " + err.Error(), Model: model, Cause: err})
		}
	}
}

// ---- Wire ----

type functionCall struct {
	Name string         `json:"name"`
	Args map[string]any `json:"args,omitempty"`
}

type part struct {
	Text             *string       `json:"text,omitempty"`
	FunctionCall     *functionCall `json:"functionCall,omitempty"`
	FunctionResponse *struct {
		Name     string         `json:"name"`
		Response map[string]any `json:"response"`
	} `json:"functionResponse,omitempty"`
	InlineData *struct {
		MimeType string `json:"mimeType"`
		Data     string `json:"data"`
	} `json:"inlineData,omitempty"`
	ThoughtSignature string `json:"thoughtSignature,omitempty"`
}

type content struct {
	Role  string `json:"role,omitempty"`
	Parts []part `json:"parts"`
}

type usage struct {
	PromptTokenCount        int `json:"promptTokenCount"`
	CandidatesTokenCount    int `json:"candidatesTokenCount"`
	CachedContentTokenCount int `json:"cachedContentTokenCount"`
	ThoughtsTokenCount      int `json:"thoughtsTokenCount"`
}

type response struct {
	Candidates []struct {
		Content *content `json:"content"`
	} `json:"candidates"`
	UsageMetadata *usage `json:"usageMetadata"`
}

func (r *response) parts() []part {
	if r == nil || len(r.Candidates) == 0 || r.Candidates[0].Content == nil {
		return nil
	}
	return r.Candidates[0].Content.Parts
}

func textPart(s string) part { return part{Text: &s} }

// toolResult: Gemini wants a tool result as an object, the content under result, parsed when it is JSON.
func toolResult(c string) map[string]any {
	var v any
	if json.Unmarshal([]byte(c), &v) == nil {
		return map[string]any{"result": v}
	}
	return map[string]any{"result": c}
}

// Request is the provider-neutral request in Gemini's shape. System turns go to systemInstruction; each tool result
// is paired with the name of the call it answers, and the results of one turn's calls go back in one content; every
// call keeps its thought signature, which Gemini 3 requires when a function-calling turn goes on.
func Request(r ai.ChatRequest) map[string]any {
	contents := []content{}
	system := []part{}
	pending := []string{}
	for _, m := range r.Messages {
		switch m.Role {
		case ai.RoleSystem:
			if m.Content != "" {
				system = append(system, textPart(m.Content))
			}
		case ai.RoleUser:
			parts := []part{}
			if len(m.Attachments) == 0 || m.Content != "" {
				parts = append(parts, textPart(m.Content))
			}
			for _, a := range m.Attachments {
				p := part{}
				p.InlineData = &struct {
					MimeType string `json:"mimeType"`
					Data     string `json:"data"`
				}{a.MimeType, base64.StdEncoding.EncodeToString(a.Data)}
				parts = append(parts, p)
			}
			contents = append(contents, content{"user", parts})
		case ai.RoleAssistant:
			parts := []part{}
			if m.Content != "" {
				parts = append(parts, textPart(m.Content))
			}
			for _, c := range m.ToolCalls {
				parts = append(parts, part{FunctionCall: &functionCall{c.Name, c.Arguments}, ThoughtSignature: c.Signature})
				pending = append(pending, c.Name)
			}
			if len(parts) == 0 { // Gemini refuses a content with no parts.
				parts = append(parts, textPart(""))
			}
			contents = append(contents, content{"model", parts})
		default:
			name := ""
			if len(pending) > 0 {
				name, pending = pending[0], pending[1:]
			} else if len(m.ToolCalls) > 0 {
				name = m.ToolCalls[0].Name
			}
			p := part{}
			p.FunctionResponse = &struct {
				Name     string         `json:"name"`
				Response map[string]any `json:"response"`
			}{name, toolResult(m.Content)}
			if n := len(contents); n > 0 && contents[n-1].Role == "user" && contents[n-1].Parts[len(contents[n-1].Parts)-1].FunctionResponse != nil {
				contents[n-1].Parts = append(contents[n-1].Parts, p)
			} else {
				contents = append(contents, content{"user", []part{p}})
			}
		}
	}
	out := map[string]any{"contents": contents}
	if len(r.Tools) > 0 {
		decls := []any{}
		for _, t := range r.Tools {
			decls = append(decls, map[string]any{"name": t.Name, "description": t.Description, "parameters": t.Parameters})
		}
		out["tools"] = []any{map[string]any{"functionDeclarations": decls}}
	}
	if len(system) > 0 {
		out["systemInstruction"] = map[string]any{"parts": system}
	}
	config := map[string]any{}
	if r.Temperature != nil {
		config["temperature"] = *r.Temperature
	}
	if r.Reasoning != "" {
		config["thinkingConfig"] = map[string]any{"thinkingLevel": r.Reasoning}
	}
	if len(config) > 0 {
		out["generationConfig"] = config
	}
	return out
}

func completion(model string, parts []part, u *usage) *ai.Completion {
	var text strings.Builder
	calls := []ai.ToolCall{}
	for _, p := range parts {
		if p.Text != nil {
			text.WriteString(*p.Text)
		}
		if p.FunctionCall != nil {
			args := p.FunctionCall.Args
			if args == nil {
				args = map[string]any{}
			}
			calls = append(calls, ai.ToolCall{Name: p.FunctionCall.Name, Arguments: args, Signature: p.ThoughtSignature})
		}
	}
	c := &ai.Completion{Model: model, Message: ai.Message{Role: ai.RoleAssistant, Content: text.String()}, ToolCalls: calls}
	if len(calls) > 0 {
		c.Message.ToolCalls = calls
	}
	if u != nil {
		c.Usage = ai.Usage{PromptTokens: u.PromptTokenCount, CompletionTokens: u.CandidatesTokenCount, CachedPromptTokens: u.CachedContentTokenCount, ThinkingTokens: u.ThoughtsTokenCount}
	}
	return c
}

// ---- Chat ----

// Chat is chat with tool calling over Gemini's generateContent (streamGenerateContent for Stream).
type Chat struct{ t *transport }

var _ ai.ChatClient = (*Chat)(nil)

// NewChat validates the options.
func NewChat(o Options) (*Chat, error) {
	t, err := newTransport(o)
	return &Chat{t}, err
}

func (c *Chat) Complete(ctx context.Context, r ai.ChatRequest) (*ai.Completion, error) {
	body, err := c.t.send(ctx, r.Model, "generateContent", Request(r), r.APIKey)
	if err != nil {
		return nil, err
	}
	res, err := decode(body, r.Model)
	if err != nil {
		return nil, err
	}
	return completion(r.Model, res.parts(), res.UsageMetadata), nil
}

func (c *Chat) Stream(ctx context.Context, r ai.ChatRequest) iter.Seq2[ai.StreamUpdate, error] {
	return func(yield func(ai.StreamUpdate, error) bool) {
		body, err := c.t.send(ctx, r.Model, "streamGenerateContent?alt=sse", Request(r), r.APIKey)
		if err != nil {
			yield(ai.StreamUpdate{}, err)
			return
		}
		parts := []part{}
		var u *usage
		for event, err := range events(body, r.Model) {
			if err != nil {
				yield(ai.StreamUpdate{}, err)
				return
			}
			if event.UsageMetadata != nil {
				u = event.UsageMetadata
			}
			for _, p := range event.parts() {
				parts = append(parts, p)
				if p.Text != nil && *p.Text != "" && !yield(ai.StreamUpdate{TextDelta: *p.Text}, nil) {
					return
				}
			}
		}
		yield(ai.StreamUpdate{Completion: completion(r.Model, parts, u)}, nil)
	}
}

// ---- Speech ----

// Voices are Gemini's prebuilt voices; each speaks every supported language.
var Voices = func() []ai.Voice {
	list := [][3]string{
		{"Kore", "feminine", "firm"}, {"Aoede", "feminine", "breezy"}, {"Leda", "feminine", "youthful"}, {"Zephyr", "feminine", "bright"},
		{"Callirrhoe", "feminine", "easy-going"}, {"Autonoe", "feminine", "bright"}, {"Despina", "feminine", "smooth"}, {"Erinome", "feminine", "clear"},
		{"Laomedeia", "feminine", "upbeat"}, {"Achernar", "feminine", "soft"}, {"Gacrux", "feminine", "mature"}, {"Pulcherrima", "feminine", "forward"},
		{"Vindemiatrix", "feminine", "gentle"}, {"Sulafat", "feminine", "warm"},
		{"Charon", "masculine", "informative"}, {"Puck", "masculine", "upbeat"}, {"Fenrir", "masculine", "excitable"}, {"Orus", "masculine", "firm"},
		{"Enceladus", "masculine", "breathy"}, {"Iapetus", "masculine", "clear"}, {"Umbriel", "masculine", "easy-going"}, {"Algieba", "masculine", "smooth"},
		{"Algenib", "masculine", "gravelly"}, {"Rasalgethi", "masculine", "informative"}, {"Alnilam", "masculine", "firm"}, {"Schedar", "masculine", "even"},
		{"Achird", "masculine", "friendly"}, {"Zubenelgenubi", "masculine", "casual"}, {"Sadachbia", "masculine", "lively"}, {"Sadaltager", "masculine", "knowledgeable"},
	}
	out := make([]ai.Voice, len(list))
	for i, v := range list {
		out[i] = ai.Voice{Name: v[0], Gender: v[1], Character: v[2]}
	}
	return out
}()

// SpeechPrompt puts the style as director's notes above the text: a plain instruction in front was sometimes read
// aloud, this layout was not.
func SpeechPrompt(text, style string) string {
	if s := strings.TrimSpace(style); s != "" {
		return "### DIRECTOR'S NOTES\n" + s + "\n\n#### TRANSCRIPT\n" + text
	}
	return text
}

// SampleRate is the rate in audio/L16;codec=pcm;rate=24000; 24 kHz when it is missing.
func SampleRate(mimeType string) int {
	for _, p := range strings.Split(mimeType, ";") {
		name, value, _ := strings.Cut(p, "=")
		if strings.TrimSpace(name) == "rate" {
			if n, err := strconv.Atoi(strings.TrimSpace(value)); err == nil {
				return n
			}
		}
	}
	return 24000
}

func isWAV(b []byte) bool {
	return len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE"
}

// WAV wraps 16-bit mono little-endian PCM in a WAV (RIFF) header.
func WAV(pcm []byte, rate int) []byte {
	out := make([]byte, 44, 44+len(pcm))
	le := binary.LittleEndian
	copy(out[0:], "RIFF")
	le.PutUint32(out[4:], uint32(36+len(pcm)))
	copy(out[8:], "WAVEfmt ")
	le.PutUint32(out[16:], 16) // fmt chunk size
	le.PutUint16(out[20:], 1)  // PCM
	le.PutUint16(out[22:], 1)  // mono
	le.PutUint32(out[24:], uint32(rate))
	le.PutUint32(out[28:], uint32(rate*2)) // byte rate
	le.PutUint16(out[32:], 2)              // block align
	le.PutUint16(out[34:], 16)             // bits per sample
	copy(out[36:], "data")
	le.PutUint32(out[40:], uint32(len(pcm)))
	return append(out, pcm...)
}

// Speech is text to speech over Gemini's speech models. Gemini answers raw PCM, which comes back wrapped as WAV, or
// (newer models) a whole WAV, which comes back as it is.
type Speech struct{ t *transport }

var _ ai.SpeechClient = (*Speech)(nil)

// NewSpeech validates the options.
func NewSpeech(o Options) (*Speech, error) {
	t, err := newTransport(o)
	return &Speech{t}, err
}

func (s *Speech) Voices() []ai.Voice { return Voices }

func speechBody(r ai.SpeechRequest) map[string]any {
	speech := map[string]any{"voiceConfig": map[string]any{"prebuiltVoiceConfig": map[string]any{"voiceName": r.Voice}}}
	if strings.TrimSpace(r.Language) != "" {
		speech["languageCode"] = r.Language
	}
	return map[string]any{
		"contents":         []content{{"user", []part{textPart(SpeechPrompt(r.Text, r.Style))}}},
		"generationConfig": map[string]any{"responseModalities": []string{"AUDIO"}, "speechConfig": speech},
	}
}

func audioOf(parts []part) ([]byte, string, bool) {
	for _, p := range parts {
		if p.InlineData != nil {
			b, err := base64.StdEncoding.DecodeString(p.InlineData.Data)
			return b, p.InlineData.MimeType, err == nil
		}
	}
	return nil, "", false
}

func (s *Speech) Synthesize(ctx context.Context, r ai.SpeechRequest) (*ai.Audio, error) {
	body, err := s.t.send(ctx, r.Model, "generateContent", speechBody(r), r.APIKey)
	if err != nil {
		return nil, err
	}
	res, err := decode(body, r.Model)
	if err != nil {
		return nil, err
	}
	data, mime, ok := audioOf(res.parts())
	if !ok {
		return nil, &ai.Error{Provider: Provider, Message: "The Gemini response carried no audio.", Model: r.Model}
	}
	if !isWAV(data) { // wrapping a whole WAV again would play its header as noise
		data = WAV(data, SampleRate(mime))
	}
	return &ai.Audio{Data: data, MimeType: "audio/wav"}, nil
}

func (s *Speech) Stream(ctx context.Context, r ai.SpeechRequest) iter.Seq2[ai.SpeechChunk, error] {
	return func(yield func(ai.SpeechChunk, error) bool) {
		body, err := s.t.send(ctx, r.Model, "streamGenerateContent?alt=sse", speechBody(r), r.APIKey)
		if err != nil {
			yield(ai.SpeechChunk{}, err)
			return
		}
		any := false
		for event, err := range events(body, r.Model) {
			if err != nil {
				yield(ai.SpeechChunk{}, err)
				return
			}
			for _, p := range event.parts() {
				if data, mime, ok := audioOf([]part{p}); ok {
					any = true
					if !yield(ai.SpeechChunk{PCM: data, SampleRate: SampleRate(mime)}, nil) {
						return
					}
				}
			}
		}
		if !any {
			yield(ai.SpeechChunk{}, &ai.Error{Provider: Provider, Message: "The Gemini stream carried no audio.", Model: r.Model})
		}
	}
}
