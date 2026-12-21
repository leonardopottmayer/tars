//! The provider-neutral AI clients: chat with tool calling and text to speech. Providers are adapter crates
//! (`tars-ai-gemini`); the conversation, the prompts and the retries above the provider's are the caller's.

use async_trait::async_trait;
use futures::stream::BoxStream;
use serde_json::{Map, Value};
use std::collections::HashMap;

/// An AI provider call failed. `permanent` is what callers act on: a permanent failure (unknown model, malformed
/// request, missing or invalid key) fails the same way on a retry; a transient one (unreachable, overloaded) may not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiError {
    pub provider: String,
    pub message: String,
    pub permanent: bool,
    /// The model the request named, when known.
    pub model: Option<String>,
    /// The HTTP status behind the failure, when the server answered.
    pub status: Option<u16>,
}

impl AiError {
    pub fn new(
        provider: &str,
        message: impl Into<String>,
        permanent: bool,
        model: Option<&str>,
    ) -> Self {
        Self {
            provider: provider.into(),
            message: message.into(),
            permanent,
            model: model.map(Into::into),
            status: None,
        }
    }
}

impl std::fmt::Display for AiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AiError {}

// ---- Chat ---------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatRole {
    System,
    User,
    Assistant,
    Tool,
}

/// Binary content sent inline with a user turn: a voice note (`audio/ogg`), a photo (`image/jpeg`). Keep it small.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatAttachment {
    pub data: Vec<u8>,
    pub mime_type: String,
}

/// A call the model chose: the tool and its arguments, which the caller validates against the tool's schema before
/// running anything. `signature` is provider state (Gemini's thought signature): send the assistant message back as it
/// came when the conversation goes on.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolCall {
    pub name: String,
    pub arguments: Map<String, Value>,
    pub id: Option<String>,
    pub signature: Option<String>,
}

/// One turn. An assistant turn may carry tool calls; a user turn may carry attachments.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: Option<String>,
    pub tool_calls: Vec<ToolCall>,
    pub attachments: Vec<ChatAttachment>,
}

impl ChatMessage {
    fn of(role: ChatRole, content: impl Into<String>) -> Self {
        Self {
            role,
            content: Some(content.into()),
            tool_calls: Vec::new(),
            attachments: Vec::new(),
        }
    }
    pub fn system(content: impl Into<String>) -> Self {
        Self::of(ChatRole::System, content)
    }
    pub fn user(content: impl Into<String>) -> Self {
        Self::of(ChatRole::User, content)
    }
    pub fn assistant(content: impl Into<String>) -> Self {
        Self::of(ChatRole::Assistant, content)
    }
    /// The result of one tool call (JSON or plain text), sent after the assistant message that made it, in the same
    /// order.
    pub fn tool(content: impl Into<String>) -> Self {
        Self::of(ChatRole::Tool, content)
    }
    pub fn with_attachment(mut self, attachment: ChatAttachment) -> Self {
        self.attachments.push(attachment);
        self
    }
}

/// A tool the model may call; `parameters` is the JSON Schema object of its arguments.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// How long a thinking model may reason before answering: less answers faster and spends fewer tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReasoningEffort {
    Minimal,
    Low,
    Medium,
    High,
}

impl ReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }
}

/// One request. The model and the key come with each call, so one client serves every model, and each user can bring
/// their own key (`api_key` overrides the provider's). `temperature: Some(0.0)` for deterministic output. Cancel by
/// dropping the future.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub tools: Vec<ToolDefinition>,
    pub temperature: Option<f64>,
    pub reasoning: Option<ReasoningEffort>,
    pub api_key: Option<String>,
}

/// Zero when the provider did not say. `cached_prompt_tokens` is part of `prompt_tokens`; `thinking_tokens` is billed
/// on top.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TokenUsage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub cached_prompt_tokens: u64,
    pub thinking_tokens: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChatCompletion {
    pub model: String,
    pub message: ChatMessage,
    pub usage: TokenUsage,
}

impl ChatCompletion {
    /// The calls the model chose; empty when it answered in prose (`message.content`).
    pub fn tool_calls(&self) -> &[ToolCall] {
        &self.message.tool_calls
    }
}

/// Text to append while the model writes, then the whole completion, the same `complete` would return.
#[derive(Debug, Clone, PartialEq)]
pub enum ChatStreamUpdate {
    TextDelta(String),
    Completion(ChatCompletion),
}

/// A chat model with tool calling. Stateless.
#[async_trait]
pub trait ChatClient: Send + Sync {
    async fn complete(&self, request: ChatRequest) -> Result<ChatCompletion, AiError>;
    fn stream(&self, request: ChatRequest)
    -> BoxStream<'static, Result<ChatStreamUpdate, AiError>>;
}

// ---- Speech -------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceGender {
    Feminine,
    Masculine,
}

/// A voice a provider offers: the name a request passes, how it sounds, and a word on its character.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SpeechVoice {
    pub name: &'static str,
    pub gender: VoiceGender,
    pub character: &'static str,
}

/// One text-to-speech request. `style` is a direction in plain language ("dry, quick pace"); `language` a BCP 47
/// code, or `None` for the provider to detect.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SpeechRequest {
    pub model: String,
    pub text: String,
    pub voice: String,
    pub style: Option<String>,
    pub language: Option<String>,
    pub api_key: Option<String>,
}

/// Encoded audio, ready to play.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpeechAudio {
    pub data: Vec<u8>,
    pub mime_type: String,
}

/// A piece of streamed speech: 16-bit little-endian mono PCM, played right after the one before.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpeechChunk {
    pub pcm: Vec<u8>,
    pub sample_rate: u32,
}

#[async_trait]
pub trait SpeechClient: Send + Sync {
    fn voices(&self) -> &[SpeechVoice];
    async fn synthesize(&self, request: SpeechRequest) -> Result<SpeechAudio, AiError>;
    /// The audio as it is generated, so playback starts long before the whole is ready.
    fn stream(&self, request: SpeechRequest) -> BoxStream<'static, Result<SpeechChunk, AiError>>;
}

// ---- Providers ----------------------------------------------------------------------------------------------------

/// Clients by provider name (`gemini`...), so one application hosts several and picks one per call, typically from
/// the user's profile.
pub struct AiProviders<T>(pub HashMap<String, T>);

impl<T> AiProviders<T> {
    /// An unknown name is a permanent [`AiError`].
    pub fn get(&self, provider: &str) -> Result<&T, AiError> {
        self.0.get(provider).ok_or_else(|| {
            AiError::new(
                provider,
                format!("No AI provider is registered under '{provider}'."),
                true,
                None,
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_a_provider_by_name_and_an_unknown_one_is_permanent() {
        let providers = AiProviders(HashMap::from([("gemini".to_string(), 1)]));
        assert_eq!(providers.get("gemini"), Ok(&1));
        let error = providers.get("openai").unwrap_err();
        assert!(error.permanent);
        assert_eq!(
            error.message,
            "No AI provider is registered under 'openai'."
        );
    }
}
