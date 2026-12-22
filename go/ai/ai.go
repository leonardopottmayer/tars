// Package ai holds the provider-neutral ports for AI: chat with tool calling and text to speech. Adapters
// (ai/gemini) implement them; an application depends on the ports and picks a provider per call with Providers.
package ai

import (
	"context"
	"fmt"
	"iter"
)

// Error is a failed provider call. Permanent is what callers act on: a permanent failure (unknown model, malformed
// request, missing or invalid key) fails the same way on a retry; a transient one (unreachable, overloaded) may not.
type Error struct {
	Provider  string
	Message   string
	Permanent bool
	Model     string // the model the request named, when known
	Status    int    // the HTTP status behind the failure, when the server answered
	Cause     error
}

func (e *Error) Error() string { return e.Provider + ": " + e.Message }
func (e *Error) Unwrap() error { return e.Cause }

// Role is who speaks a turn.
type Role string

const (
	RoleSystem    Role = "system"
	RoleUser      Role = "user"
	RoleAssistant Role = "assistant"
	RoleTool      Role = "tool"
)

// Attachment is binary content sent inline with a user turn: a voice note (audio/ogg), a photo (image/jpeg). Keep it
// small.
type Attachment struct {
	Data     []byte
	MimeType string
}

// ToolCall is a call the model chose: the tool and its arguments, which the caller validates against the tool's schema
// before running anything. Signature is provider state (Gemini's thought signature): send the assistant message back
// as it came when the conversation goes on.
type ToolCall struct {
	Name      string
	Arguments map[string]any
	ID        string
	Signature string
}

// Message is one turn. An assistant turn may carry tool calls; a user turn may carry attachments.
type Message struct {
	Role        Role
	Content     string
	ToolCalls   []ToolCall
	Attachments []Attachment
}

func SystemMessage(content string) Message { return Message{Role: RoleSystem, Content: content} }
func UserMessage(content string, attachments ...Attachment) Message {
	return Message{Role: RoleUser, Content: content, Attachments: attachments}
}

// ToolMessage is the result of one tool call (JSON or plain text), sent after the assistant message that made it, in
// the same order.
func ToolMessage(content string) Message { return Message{Role: RoleTool, Content: content} }

// ToolDefinition is a tool the model may call; Parameters is the JSON Schema object of its arguments.
type ToolDefinition struct {
	Name        string
	Description string
	Parameters  map[string]any
}

// ReasoningEffort is how long a thinking model may reason before answering.
type ReasoningEffort string

const (
	Minimal ReasoningEffort = "minimal"
	Low     ReasoningEffort = "low"
	Medium  ReasoningEffort = "medium"
	High    ReasoningEffort = "high"
)

// ChatRequest is one request. The model and the key come with each call, so one client serves every model, and each
// user can bring their own key (APIKey overrides the provider's). Temperature 0 (set) for deterministic output.
type ChatRequest struct {
	Model       string
	Messages    []Message
	Tools       []ToolDefinition
	Temperature *float64
	Reasoning   ReasoningEffort
	APIKey      string
}

// Usage counts tokens; zero when the provider did not say. CachedPromptTokens is part of PromptTokens;
// ThinkingTokens is billed on top.
type Usage struct {
	PromptTokens, CompletionTokens, CachedPromptTokens, ThinkingTokens int
}

// Completion is the model's answer. ToolCalls is empty when it answered in prose (Message.Content).
type Completion struct {
	Model     string
	Message   Message
	Usage     Usage
	ToolCalls []ToolCall
}

// StreamUpdate is text to append while the model writes (TextDelta), then the whole completion, the same Complete
// would return.
type StreamUpdate struct {
	TextDelta  string
	Completion *Completion
}

// ChatClient is a chat model with tool calling. Stateless: the conversation, the prompts and the retries above the
// provider's are the caller's.
type ChatClient interface {
	Complete(ctx context.Context, request ChatRequest) (*Completion, error)
	Stream(ctx context.Context, request ChatRequest) iter.Seq2[StreamUpdate, error]
}

// Voice is a voice a provider offers: the name a request passes, how it sounds, and a word on its character.
type Voice struct {
	Name      string
	Gender    string // feminine or masculine
	Character string
}

// SpeechRequest is one text-to-speech request. Style is a direction in plain language ("dry, quick pace"); Language
// a BCP 47 code, or empty for the provider to detect.
type SpeechRequest struct {
	Model, Text, Voice, Style, Language, APIKey string
}

// Audio is encoded audio, ready to play.
type Audio struct {
	Data     []byte
	MimeType string
}

// SpeechChunk is a piece of streamed speech: 16-bit little-endian mono PCM, played right after the one before.
type SpeechChunk struct {
	PCM        []byte
	SampleRate int
}

// SpeechClient turns text into speech.
type SpeechClient interface {
	Voices() []Voice
	Synthesize(ctx context.Context, request SpeechRequest) (*Audio, error)
	// Stream is the audio as it is generated, so playback starts long before the whole is ready.
	Stream(ctx context.Context, request SpeechRequest) iter.Seq2[SpeechChunk, error]
}

// Providers are clients by provider name (gemini, ...), so one application hosts several and picks one per call,
// typically from the user's profile.
type Providers[T any] map[string]T

// Get is the client of a provider; an unknown name is a permanent *Error.
func (p Providers[T]) Get(provider string) (T, error) {
	c, ok := p[provider]
	if !ok {
		return c, &Error{Provider: provider, Message: fmt.Sprintf("No AI provider is registered under '%s'.", provider), Permanent: true}
	}
	return c, nil
}
