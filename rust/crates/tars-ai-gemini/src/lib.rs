//! Gemini for tars-ai: chat with tool calling over `generateContent` (`streamGenerateContent` for streams) and text to
//! speech, over reqwest, with retries of transient failures.

use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use bytes::Bytes;
use futures::stream::{self, BoxStream, StreamExt};
use serde_json::{Map, Value, json};
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;
use tars_ai::*;

/// The name both clients register under in `AiProviders`.
pub const GEMINI: &str = "gemini";

#[derive(Debug, Clone)]
pub struct GeminiOptions {
    /// Used when a request carries no `api_key`; `None` when every user brings their own.
    pub api_key: Option<String>,
    pub base_url: String,
    /// Until the response starts. 100 seconds.
    pub request_timeout: Duration,
    /// Retries of a transient failure (408, 429, 5xx, network), with exponential backoff and jitter, honouring
    /// `Retry-After`. 3; 0 turns them off.
    pub max_retries: u32,
    /// The first backoff. 1 second.
    pub retry_base_delay: Duration,
}

impl Default for GeminiOptions {
    fn default() -> Self {
        Self {
            api_key: None,
            base_url: "https://generativelanguage.googleapis.com/".into(),
            request_timeout: Duration::from_secs(100),
            max_retries: 3,
            retry_base_delay: Duration::from_secs(1),
        }
    }
}

fn error(message: impl Into<String>, permanent: bool, model: &str) -> AiError {
    AiError::new(GEMINI, message, permanent, Some(model))
}

// ---- Transport ----------------------------------------------------------------------------------------------------

struct Transport {
    http: reqwest::Client,
    base: String,
    options: GeminiOptions,
}

impl Transport {
    fn new(options: GeminiOptions) -> Result<Arc<Self>, String> {
        if !options.base_url.starts_with("http://") && !options.base_url.starts_with("https://") {
            return Err("The Gemini base_url must be an http or https URL.".into());
        }
        if options.request_timeout.is_zero() {
            return Err("The Gemini request_timeout must be positive.".into());
        }
        let base = options.base_url.trim_end_matches('/').to_owned();
        Ok(Arc::new(Self {
            http: reqwest::Client::new(),
            base,
            options,
        }))
    }

    fn backoff(&self, attempt: u32, retry_after: Option<&str>) -> Duration {
        if let Some(value) = retry_after {
            if let Ok(seconds) = value.trim().parse::<f64>() {
                return Duration::from_secs_f64(seconds.max(0.0));
            }
            if let Ok(date) = chrono::DateTime::parse_from_rfc2822(value) {
                return (date.with_timezone(&chrono::Utc) - chrono::Utc::now())
                    .to_std()
                    .unwrap_or_default();
            }
        }
        self.options
            .retry_base_delay
            .mul_f64(2f64.powi(attempt as i32) * (0.5 + rand::random::<f64>() / 2.0))
    }

    /// Posts to `models/{model}:{method}` and returns the successful response; every failure is a classified error.
    async fn send(
        &self,
        model: &str,
        method: &str,
        body: &Value,
        api_key: Option<&str>,
    ) -> Result<reqwest::Response, AiError> {
        let key = api_key
            .filter(|k| !k.is_empty())
            .or(self.options.api_key.as_deref())
            .filter(|k| !k.trim().is_empty());
        let Some(key) = key else {
            return Err(error(
                "No Gemini API key: set api_key on the request or on the provider.",
                true,
                model,
            ));
        };
        let url = format!("{}/v1beta/models/{model}:{method}", self.base);
        let mut attempt = 0;
        loop {
            let request = self
                .http
                .post(&url)
                .header("x-goog-api-key", key)
                .json(body)
                .send();
            // The deadline covers the wait for the response to start, not a stream still being read.
            let response = match tokio::time::timeout(self.options.request_timeout, request).await {
                Ok(Ok(response)) => response,
                failed => {
                    if attempt < self.options.max_retries {
                        tokio::time::sleep(self.backoff(attempt, None)).await;
                        attempt += 1;
                        continue;
                    }
                    let reason = match failed {
                        Ok(Err(e)) => e.to_string(),
                        _ => "The Gemini request timed out.".into(),
                    };
                    return Err(error(
                        format!("Could not reach the Gemini endpoint: {reason}"),
                        false,
                        model,
                    ));
                }
            };
            let status = response.status().as_u16();
            if response.status().is_success() {
                return Ok(response);
            }
            let retry_after = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned);
            let text = response.text().await.unwrap_or_default();
            if (status == 408 || status == 429 || status >= 500)
                && attempt < self.options.max_retries
            {
                tokio::time::sleep(self.backoff(attempt, retry_after.as_deref())).await;
                attempt += 1;
                continue;
            }
            let detail = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v["error"]["message"].as_str().map(|m| format!(" {m}")))
                .unwrap_or_default();
            // Bad request, key, permission, model, method, size or content: retrying the same call can't fix them.
            let permanent = matches!(status, 400 | 401 | 403 | 404 | 405 | 413 | 422);
            let mut e = error(
                format!("Gemini returned {status}.{detail}"),
                permanent,
                model,
            );
            e.status = Some(status);
            return Err(e);
        }
    }
}

async fn json_of(response: reqwest::Response, model: &str) -> Result<Value, AiError> {
    response
        .json()
        .await
        .map_err(|_| error("The Gemini response was not valid JSON.", false, model))
}

/// The JSON of each server-sent event, read from the body as it arrives.
struct Events {
    body: BoxStream<'static, reqwest::Result<Bytes>>,
    buffer: Vec<u8>,
    lines: VecDeque<String>,
    done: bool,
    model: String,
}

impl Events {
    fn new(response: reqwest::Response, model: &str) -> Self {
        Self {
            body: response.bytes_stream().boxed(),
            buffer: Vec::new(),
            lines: VecDeque::new(),
            done: false,
            model: model.into(),
        }
    }

    async fn next(&mut self) -> Option<Result<Value, AiError>> {
        loop {
            while let Some(line) = self.lines.pop_front() {
                if let Some(data) = line.strip_prefix("data:") {
                    let event = serde_json::from_str(data.trim());
                    return Some(event.map_err(|_| {
                        error(
                            "A Gemini stream event was not valid JSON.",
                            false,
                            &self.model,
                        )
                    }));
                }
            }
            if self.done {
                return None;
            }
            match self.body.next().await {
                Some(Ok(chunk)) => self.buffer.extend_from_slice(&chunk),
                Some(Err(e)) => {
                    self.done = true;
                    return Some(Err(error(
                        format!("The Gemini stream broke: {e}"),
                        false,
                        &self.model,
                    )));
                }
                None => {
                    self.done = true;
                    self.buffer.push(b'\n');
                }
            }
            while let Some(end) = self.buffer.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = self.buffer.drain(..=end).collect();
                self.lines.push_back(
                    String::from_utf8_lossy(&line)
                        .trim_end_matches(['\r', '\n'])
                        .to_owned(),
                );
            }
        }
    }
}

// ---- Wire ---------------------------------------------------------------------------------------------------------

/// Gemini wants a tool result as an object: the content under `result`, parsed when it is JSON.
fn tool_result(content: Option<&str>) -> Value {
    let content = content.unwrap_or("");
    json!({ "result": serde_json::from_str::<Value>(content).unwrap_or_else(|_| json!(content)) })
}

/// The provider-neutral request in Gemini's shape. System turns go to `systemInstruction`; each tool result is paired
/// with the name of the call it answers, and the results of one turn's calls go back in one content; every call keeps
/// its thought signature, which Gemini 3 requires when a function-calling turn goes on.
pub fn to_gemini_request(request: &ChatRequest) -> Value {
    let mut contents: Vec<Value> = Vec::new();
    let mut system: Vec<Value> = Vec::new();
    let mut pending: VecDeque<String> = VecDeque::new();
    for message in &request.messages {
        match message.role {
            ChatRole::System => {
                if let Some(text) = message.content.as_deref().filter(|t| !t.is_empty()) {
                    system.push(json!({ "text": text }));
                }
            }
            ChatRole::User => {
                let mut parts = Vec::new();
                if message.attachments.is_empty() {
                    parts.push(json!({ "text": message.content.as_deref().unwrap_or("") }));
                } else {
                    if let Some(text) = message.content.as_deref().filter(|t| !t.is_empty()) {
                        parts.push(json!({ "text": text }));
                    }
                    for a in &message.attachments {
                        parts.push(json!({ "inlineData": { "mimeType": a.mime_type, "data": B64.encode(&a.data) } }));
                    }
                }
                contents.push(json!({ "role": "user", "parts": parts }));
            }
            ChatRole::Assistant => {
                let mut parts = Vec::new();
                if let Some(text) = message.content.as_deref().filter(|t| !t.is_empty()) {
                    parts.push(json!({ "text": text }));
                }
                for call in &message.tool_calls {
                    let mut part =
                        json!({ "functionCall": { "name": call.name, "args": call.arguments } });
                    if let Some(signature) = &call.signature {
                        part["thoughtSignature"] = json!(signature);
                    }
                    parts.push(part);
                    pending.push_back(call.name.clone());
                }
                // Gemini refuses a content with no parts.
                if parts.is_empty() {
                    parts.push(json!({ "text": "" }));
                }
                contents.push(json!({ "role": "model", "parts": parts }));
            }
            ChatRole::Tool => {
                let name = pending
                    .pop_front()
                    .or_else(|| message.tool_calls.first().map(|c| c.name.clone()))
                    .unwrap_or_default();
                let part = json!({ "functionResponse": { "name": name, "response": tool_result(message.content.as_deref()) } });
                let grouped = contents.last_mut().filter(|c| {
                    c["role"] == "user"
                        && c["parts"]
                            .as_array()
                            .and_then(|p| p.last())
                            .is_some_and(|p| p.get("functionResponse").is_some())
                });
                match grouped {
                    Some(previous) => previous["parts"].as_array_mut().expect("parts").push(part),
                    None => contents.push(json!({ "role": "user", "parts": [part] })),
                }
            }
        }
    }
    let mut wire = json!({ "contents": contents });
    if !request.tools.is_empty() {
        let declarations: Vec<Value> = request
            .tools
            .iter()
            .map(|t| json!({ "name": t.name, "description": t.description, "parameters": t.parameters }))
            .collect();
        wire["tools"] = json!([{ "functionDeclarations": declarations }]);
    }
    if !system.is_empty() {
        wire["systemInstruction"] = json!({ "parts": system });
    }
    let mut config = Map::new();
    if let Some(t) = request.temperature {
        config.insert("temperature".into(), json!(t));
    }
    if let Some(r) = request.reasoning {
        config.insert(
            "thinkingConfig".into(),
            json!({ "thinkingLevel": r.as_str() }),
        );
    }
    if !config.is_empty() {
        wire["generationConfig"] = Value::Object(config);
    }
    wire
}

fn parts_of(response: &Value) -> Vec<Value> {
    response["candidates"][0]["content"]["parts"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn to_completion(model: &str, parts: &[Value], usage: &Value) -> ChatCompletion {
    let text: String = parts.iter().filter_map(|p| p["text"].as_str()).collect();
    let tool_calls = parts
        .iter()
        .filter_map(|p| {
            let call = p.get("functionCall")?;
            Some(ToolCall {
                name: call["name"].as_str().unwrap_or_default().into(),
                arguments: call["args"].as_object().cloned().unwrap_or_default(),
                id: None,
                signature: p["thoughtSignature"].as_str().map(Into::into),
            })
        })
        .collect();
    let count = |name: &str| usage[name].as_u64().unwrap_or(0);
    ChatCompletion {
        model: model.into(),
        message: ChatMessage {
            role: ChatRole::Assistant,
            content: (!text.is_empty()).then_some(text),
            tool_calls,
            attachments: Vec::new(),
        },
        usage: TokenUsage {
            prompt_tokens: count("promptTokenCount"),
            completion_tokens: count("candidatesTokenCount"),
            cached_prompt_tokens: count("cachedContentTokenCount"),
            thinking_tokens: count("thoughtsTokenCount"),
        },
    }
}

// ---- Chat ---------------------------------------------------------------------------------------------------------

/// Chat with tool calling over Gemini.
pub struct GeminiChat(Arc<Transport>);

impl GeminiChat {
    /// Refuses a base URL that is not http(s) and a zero timeout.
    pub fn new(options: GeminiOptions) -> Result<Self, String> {
        Transport::new(options).map(Self)
    }
}

enum ChatStep {
    Start(Arc<Transport>, ChatRequest),
    Reading {
        events: Events,
        parts: Vec<Value>,
        usage: Value,
        deltas: VecDeque<String>,
        model: String,
    },
    Done,
}

#[async_trait]
impl ChatClient for GeminiChat {
    async fn complete(&self, request: ChatRequest) -> Result<ChatCompletion, AiError> {
        let wire = to_gemini_request(&request);
        let response = self
            .0
            .send(
                &request.model,
                "generateContent",
                &wire,
                request.api_key.as_deref(),
            )
            .await?;
        let body = json_of(response, &request.model).await?;
        Ok(to_completion(
            &request.model,
            &parts_of(&body),
            &body["usageMetadata"],
        ))
    }

    fn stream(
        &self,
        request: ChatRequest,
    ) -> BoxStream<'static, Result<ChatStreamUpdate, AiError>> {
        stream::unfold(
            ChatStep::Start(self.0.clone(), request),
            |mut step| async move {
                loop {
                    step = match step {
                        ChatStep::Done => return None,
                        ChatStep::Start(transport, request) => {
                            let wire = to_gemini_request(&request);
                            let sent = transport.send(
                                &request.model,
                                "streamGenerateContent?alt=sse",
                                &wire,
                                request.api_key.as_deref(),
                            );
                            match sent.await {
                                Err(e) => return Some((Err(e), ChatStep::Done)),
                                Ok(response) => ChatStep::Reading {
                                    events: Events::new(response, &request.model),
                                    parts: Vec::new(),
                                    usage: Value::Null,
                                    deltas: VecDeque::new(),
                                    model: request.model,
                                },
                            }
                        }
                        ChatStep::Reading {
                            mut events,
                            mut parts,
                            mut usage,
                            mut deltas,
                            model,
                        } => {
                            if let Some(text) = deltas.pop_front() {
                                let next = ChatStep::Reading {
                                    events,
                                    parts,
                                    usage,
                                    deltas,
                                    model,
                                };
                                return Some((Ok(ChatStreamUpdate::TextDelta(text)), next));
                            }
                            match events.next().await {
                                Some(Err(e)) => return Some((Err(e), ChatStep::Done)),
                                None => {
                                    let completion = to_completion(&model, &parts, &usage);
                                    return Some((
                                        Ok(ChatStreamUpdate::Completion(completion)),
                                        ChatStep::Done,
                                    ));
                                }
                                Some(Ok(event)) => {
                                    if !event["usageMetadata"].is_null() {
                                        usage = event["usageMetadata"].clone();
                                    }
                                    for part in parts_of(&event) {
                                        if let Some(text) =
                                            part["text"].as_str().filter(|t| !t.is_empty())
                                        {
                                            deltas.push_back(text.into());
                                        }
                                        parts.push(part);
                                    }
                                    ChatStep::Reading {
                                        events,
                                        parts,
                                        usage,
                                        deltas,
                                        model,
                                    }
                                }
                            }
                        }
                    }
                }
            },
        )
        .boxed()
    }
}

// ---- Speech -------------------------------------------------------------------------------------------------------

const fn voice(name: &'static str, gender: VoiceGender, character: &'static str) -> SpeechVoice {
    SpeechVoice {
        name,
        gender,
        character,
    }
}
use VoiceGender::{Feminine as F, Masculine as M};

/// Gemini's prebuilt voices; each speaks every supported language.
pub const GEMINI_VOICES: [SpeechVoice; 30] = [
    voice("Kore", F, "firm"),
    voice("Aoede", F, "breezy"),
    voice("Leda", F, "youthful"),
    voice("Zephyr", F, "bright"),
    voice("Callirrhoe", F, "easy-going"),
    voice("Autonoe", F, "bright"),
    voice("Despina", F, "smooth"),
    voice("Erinome", F, "clear"),
    voice("Laomedeia", F, "upbeat"),
    voice("Achernar", F, "soft"),
    voice("Gacrux", F, "mature"),
    voice("Pulcherrima", F, "forward"),
    voice("Vindemiatrix", F, "gentle"),
    voice("Sulafat", F, "warm"),
    voice("Charon", M, "informative"),
    voice("Puck", M, "upbeat"),
    voice("Fenrir", M, "excitable"),
    voice("Orus", M, "firm"),
    voice("Enceladus", M, "breathy"),
    voice("Iapetus", M, "clear"),
    voice("Umbriel", M, "easy-going"),
    voice("Algieba", M, "smooth"),
    voice("Algenib", M, "gravelly"),
    voice("Rasalgethi", M, "informative"),
    voice("Alnilam", M, "firm"),
    voice("Schedar", M, "even"),
    voice("Achird", M, "friendly"),
    voice("Zubenelgenubi", M, "casual"),
    voice("Sadachbia", M, "lively"),
    voice("Sadaltager", M, "knowledgeable"),
];

/// The style as director's notes above the text: a plain instruction in front was sometimes read aloud, this layout
/// was not.
pub fn speech_prompt(text: &str, style: Option<&str>) -> String {
    match style.map(str::trim).filter(|s| !s.is_empty()) {
        Some(style) => format!("### DIRECTOR'S NOTES\n{style}\n\n#### TRANSCRIPT\n{text}"),
        None => text.into(),
    }
}

/// The rate in `audio/L16;codec=pcm;rate=24000`; 24 kHz when it is missing.
pub fn sample_rate(mime_type: &str) -> u32 {
    mime_type
        .split(';')
        .find_map(|p| {
            p.split_once('=')
                .filter(|(n, _)| n.trim() == "rate")
                .and_then(|(_, v)| v.trim().parse().ok())
        })
        .unwrap_or(24000)
}

fn is_wav(data: &[u8]) -> bool {
    data.len() >= 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WAVE"
}

/// 16-bit mono little-endian PCM in a WAV (RIFF) header.
pub fn wav(pcm: &[u8], rate: u32) -> Vec<u8> {
    let len = pcm.len() as u32;
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

fn speech_body(request: &SpeechRequest) -> Value {
    let mut speech =
        json!({ "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": request.voice } } });
    if let Some(language) = request.language.as_deref().filter(|l| !l.trim().is_empty()) {
        speech["languageCode"] = json!(language);
    }
    json!({
        "contents": [{ "role": "user", "parts": [{ "text": speech_prompt(&request.text, request.style.as_deref()) }] }],
        "generationConfig": { "responseModalities": ["AUDIO"], "speechConfig": speech }
    })
}

fn audio_of(part: &Value) -> Option<(Vec<u8>, String)> {
    let data = part["inlineData"]["data"].as_str()?;
    Some((
        B64.decode(data).ok()?,
        part["inlineData"]["mimeType"]
            .as_str()
            .unwrap_or_default()
            .into(),
    ))
}

/// Text to speech over Gemini's speech models. Gemini answers raw PCM, which comes back wrapped as WAV, or (newer
/// models) a whole WAV with a provenance chunk after the samples, which comes back as it is.
pub struct GeminiSpeech(Arc<Transport>);

impl GeminiSpeech {
    pub fn new(options: GeminiOptions) -> Result<Self, String> {
        Transport::new(options).map(Self)
    }
}

enum SpeechStep {
    Start(Arc<Transport>, SpeechRequest),
    Reading {
        events: Events,
        chunks: VecDeque<SpeechChunk>,
        any: bool,
        model: String,
    },
    Done,
}

#[async_trait]
impl SpeechClient for GeminiSpeech {
    fn voices(&self) -> &[SpeechVoice] {
        &GEMINI_VOICES
    }

    async fn synthesize(&self, request: SpeechRequest) -> Result<SpeechAudio, AiError> {
        let response = self
            .0
            .send(
                &request.model,
                "generateContent",
                &speech_body(&request),
                request.api_key.as_deref(),
            )
            .await?;
        let body = json_of(response, &request.model).await?;
        let audio = parts_of(&body).iter().find_map(audio_of);
        let Some((bytes, mime_type)) = audio else {
            return Err(error(
                "The Gemini response carried no audio.",
                false,
                &request.model,
            ));
        };
        // Wrapping a whole WAV again would play its header and its provenance chunk as noise.
        let data = if is_wav(&bytes) {
            bytes
        } else {
            wav(&bytes, sample_rate(&mime_type))
        };
        Ok(SpeechAudio {
            data,
            mime_type: "audio/wav".into(),
        })
    }

    fn stream(&self, request: SpeechRequest) -> BoxStream<'static, Result<SpeechChunk, AiError>> {
        stream::unfold(
            SpeechStep::Start(self.0.clone(), request),
            |mut step| async move {
                loop {
                    step = match step {
                        SpeechStep::Done => return None,
                        SpeechStep::Start(transport, request) => {
                            let body = speech_body(&request);
                            match transport
                                .send(
                                    &request.model,
                                    "streamGenerateContent?alt=sse",
                                    &body,
                                    request.api_key.as_deref(),
                                )
                                .await
                            {
                                Err(e) => return Some((Err(e), SpeechStep::Done)),
                                Ok(response) => SpeechStep::Reading {
                                    events: Events::new(response, &request.model),
                                    chunks: VecDeque::new(),
                                    any: false,
                                    model: request.model,
                                },
                            }
                        }
                        SpeechStep::Reading {
                            mut events,
                            mut chunks,
                            any,
                            model,
                        } => {
                            if let Some(chunk) = chunks.pop_front() {
                                return Some((
                                    Ok(chunk),
                                    SpeechStep::Reading {
                                        events,
                                        chunks,
                                        any: true,
                                        model,
                                    },
                                ));
                            }
                            match events.next().await {
                                Some(Err(e)) => return Some((Err(e), SpeechStep::Done)),
                                None if any => return None,
                                None => {
                                    return Some((
                                        Err(error(
                                            "The Gemini stream carried no audio.",
                                            false,
                                            &model,
                                        )),
                                        SpeechStep::Done,
                                    ));
                                }
                                Some(Ok(event)) => {
                                    for (pcm, mime_type) in
                                        parts_of(&event).iter().filter_map(audio_of)
                                    {
                                        chunks.push_back(SpeechChunk {
                                            pcm,
                                            sample_rate: sample_rate(&mime_type),
                                        });
                                    }
                                    SpeechStep::Reading {
                                        events,
                                        chunks,
                                        any,
                                        model,
                                    }
                                }
                            }
                        }
                    }
                }
            },
        )
        .boxed()
    }
}
