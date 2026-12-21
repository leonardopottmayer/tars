//! A Telegram Bot API client and the helpers a bot needs. [`TelegramClient`] is the contract (fake it in tests);
//! [`BotApiClient`] talks to the Bot API over reqwest. Failures are a [`TelegramError`] that says whether retrying can
//! help, and never carries the bot token.

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use subtle::ConstantTimeEq;

/// Telegram's limit on a button's callback data.
pub const MAX_CALLBACK_DATA_BYTES: usize = 64;
/// The header Telegram sends with the secret token given to `set_webhook`.
pub const SECRET_TOKEN_HEADER: &str = "X-Telegram-Bot-Api-Secret-Token";
/// The bot [`TelegramBots::get`] answers without a name.
pub const DEFAULT_BOT: &str = "default";

/// A failed call. `permanent` failures (4xx but 429) won't succeed on retry; for a 429, `retry_after_seconds` says when.
#[derive(Debug, Clone, thiserror::Error)]
#[error("{message}")]
pub struct TelegramError {
    pub method: String,
    pub message: String,
    pub permanent: bool,
    pub error_code: Option<u16>,
    pub retry_after_seconds: Option<u64>,
}

impl TelegramError {
    fn new(method: &str, message: impl Into<String>, permanent: bool) -> Self {
        Self {
            method: method.into(),
            message: message.into(),
            permanent,
            error_code: None,
            retry_after_seconds: None,
        }
    }

    fn invalid(method: &str, message: impl Into<String>) -> Self {
        Self::new(method, message, true)
    }
}

pub fn is_permanent_telegram_error(code: Option<u16>) -> bool {
    matches!(code, Some(c) if (400..500).contains(&c) && c != 429)
}

/// A chat id or a public `@username`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum ChatId {
    Id(i64),
    Username(String),
}

impl From<i64> for ChatId {
    fn from(id: i64) -> Self {
        Self::Id(id)
    }
}

impl From<&str> for ChatId {
    fn from(username: &str) -> Self {
        Self::Username(username.into())
    }
}

impl std::fmt::Display for ChatId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Id(id) => write!(f, "{id}"),
            Self::Username(name) => f.write_str(name),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InlineButton {
    Callback {
        label: String,
        callback_data: String,
    },
    Link {
        label: String,
        url: String,
    },
}

/// A button that sends `callback_data` back to the bot: at most 64 UTF-8 bytes, so store bigger payloads and send
/// their id.
pub fn callback_button(label: &str, callback_data: &str) -> Result<InlineButton, TelegramError> {
    if label.trim().is_empty() {
        return Err(TelegramError::invalid(
            "callbackButton",
            "Button label must not be empty.",
        ));
    }
    if callback_data.is_empty() {
        return Err(TelegramError::invalid(
            "callbackButton",
            "Callback data must not be empty.",
        ));
    }
    let bytes = callback_data.len();
    if bytes > MAX_CALLBACK_DATA_BYTES {
        return Err(TelegramError::invalid(
            "callbackButton",
            format!(
                "Callback data is {bytes} UTF-8 bytes; Telegram allows at most {MAX_CALLBACK_DATA_BYTES}. Store the payload and use its id."
            ),
        ));
    }
    Ok(InlineButton::Callback {
        label: label.into(),
        callback_data: callback_data.into(),
    })
}

pub fn link_button(label: &str, url: &str) -> Result<InlineButton, TelegramError> {
    if label.trim().is_empty() {
        return Err(TelegramError::invalid(
            "linkButton",
            "Button label must not be empty.",
        ));
    }
    let url = reqwest::Url::parse(url)
        .map_err(|e| TelegramError::invalid("linkButton", format!("Invalid button url: {e}")))?;
    Ok(InlineButton::Link {
        label: label.into(),
        url: url.into(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseMode {
    MarkdownV2,
    Html,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelegramMessage {
    pub chat_id: ChatId,
    pub text: String,
    pub parse_mode: Option<ParseMode>,
    /// Rows of inline buttons.
    pub keyboard: Vec<Vec<InlineButton>>,
    pub disable_notification: bool,
    pub disable_link_preview: bool,
    pub reply_to_message_id: Option<i64>,
}

impl TelegramMessage {
    pub fn new(chat_id: impl Into<ChatId>, text: impl Into<String>) -> Self {
        Self {
            chat_id: chat_id.into(),
            text: text.into(),
            parse_mode: None,
            keyboard: Vec::new(),
            disable_notification: false,
            disable_link_preview: false,
            reply_to_message_id: None,
        }
    }

    /// The `sendMessage` body: snake_case, nothing for options left off.
    pub fn to_request(&self) -> Value {
        let mut body = json!({ "chat_id": self.chat_id, "text": self.text });
        if let Some(mode) = self.parse_mode {
            body["parse_mode"] = json!(match mode {
                ParseMode::MarkdownV2 => "MarkdownV2",
                ParseMode::Html => "HTML",
            });
        }
        if self.disable_notification {
            body["disable_notification"] = json!(true);
        }
        if self.disable_link_preview {
            body["link_preview_options"] = json!({ "is_disabled": true });
        }
        if let Some(id) = self.reply_to_message_id {
            body["reply_parameters"] = json!({ "message_id": id });
        }
        if !self.keyboard.is_empty() {
            let rows: Vec<Vec<Value>> = self
                .keyboard
                .iter()
                .map(|row| {
                    row.iter()
                        .map(|b| match b {
                            InlineButton::Callback {
                                label,
                                callback_data,
                            } => {
                                json!({ "text": label, "callback_data": callback_data })
                            }
                            InlineButton::Link { label, url } => {
                                json!({ "text": label, "url": url })
                            }
                        })
                        .collect()
                })
                .collect();
            body["reply_markup"] = json!({ "inline_keyboard": rows });
        }
        body
    }
}

/// A voice note: OGG/Opus bytes.
#[derive(Debug, Clone, PartialEq)]
pub struct TelegramVoice {
    pub chat_id: ChatId,
    pub audio: Vec<u8>,
    pub duration_seconds: Option<f64>,
    pub caption: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelegramSendResult {
    pub chat_id: ChatId,
    pub message_id: i64,
    pub sent_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelegramUpdate {
    pub update_id: i64,
    pub message: Option<TelegramIncomingMessage>,
    pub callback_query: Option<TelegramCallbackQuery>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelegramIncomingMessage {
    pub message_id: i64,
    pub chat: TelegramChat,
    pub from: Option<TelegramSender>,
    pub sent_at: DateTime<Utc>,
    /// The text, or a media message's caption.
    pub text: Option<String>,
    pub media: Option<TelegramMedia>,
    pub reply_to_message_id: Option<i64>,
    /// Shared by the messages of one album.
    pub media_group_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelegramCallbackQuery {
    pub id: String,
    pub from: TelegramSender,
    pub data: Option<String>,
    pub chat: Option<TelegramChat>,
    pub message_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TelegramChat {
    pub id: i64,
    /// `private`, `group`, `supergroup` or `channel`.
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TelegramSender {
    pub id: i64,
    #[serde(default)]
    pub is_bot: bool,
    pub username: Option<String>,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub language_code: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Voice,
    Audio,
    Photo,
    Video,
    VideoNote,
    Document,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelegramMedia {
    pub kind: MediaKind,
    pub file_id: String,
    pub mime_type: Option<String>,
    pub duration_seconds: Option<u64>,
    pub file_size_bytes: Option<u64>,
    pub file_name: Option<String>,
}

#[derive(Deserialize)]
struct WireFile {
    file_id: String,
    mime_type: Option<String>,
    duration: Option<u64>,
    file_size: Option<u64>,
    file_name: Option<String>,
}

#[derive(Deserialize)]
struct WireReply {
    message_id: i64,
}

#[derive(Deserialize)]
struct WireMessage {
    message_id: i64,
    date: i64,
    chat: TelegramChat,
    from: Option<TelegramSender>,
    text: Option<String>,
    caption: Option<String>,
    reply_to_message: Option<WireReply>,
    media_group_id: Option<String>,
    voice: Option<WireFile>,
    audio: Option<WireFile>,
    video_note: Option<WireFile>,
    video: Option<WireFile>,
    document: Option<WireFile>,
    photo: Option<Vec<WireFile>>,
}

#[derive(Deserialize)]
struct WireCallbackMessage {
    message_id: i64,
    chat: TelegramChat,
}

#[derive(Deserialize)]
struct WireCallbackQuery {
    id: String,
    from: TelegramSender,
    data: Option<String>,
    message: Option<WireCallbackMessage>,
}

#[derive(Deserialize)]
struct WireUpdate {
    update_id: i64,
    message: Option<WireMessage>,
    callback_query: Option<WireCallbackQuery>,
}

fn time(seconds: i64) -> DateTime<Utc> {
    DateTime::from_timestamp(seconds, 0).unwrap_or_default()
}

fn media(m: WireMessage) -> (WireMessage, Option<TelegramMedia>) {
    let mut m = m;
    let picked = [
        (m.voice.take(), MediaKind::Voice),
        (m.audio.take(), MediaKind::Audio),
        (m.video_note.take(), MediaKind::VideoNote),
        (m.video.take(), MediaKind::Video),
        (m.document.take(), MediaKind::Document),
        // Photos come in every size, the original last.
        (m.photo.take().and_then(|mut p| p.pop()), MediaKind::Photo),
    ]
    .into_iter()
    .find_map(|(file, kind)| file.map(|f| (f, kind)));
    let media = picked.map(|(f, kind)| TelegramMedia {
        kind,
        file_id: f.file_id,
        mime_type: f.mime_type,
        duration_seconds: f.duration,
        file_size_bytes: f.file_size,
        file_name: f.file_name,
    });
    (m, media)
}

fn incoming(m: WireMessage) -> TelegramIncomingMessage {
    let (m, media) = media(m);
    TelegramIncomingMessage {
        message_id: m.message_id,
        chat: m.chat,
        from: m.from,
        sent_at: time(m.date),
        text: m.text.or(m.caption),
        media,
        reply_to_message_id: m.reply_to_message.map(|r| r.message_id),
        media_group_id: m.media_group_id,
    }
}

/// Normalizes a raw update: what `get_updates` returns, and what a webhook endpoint does with the JSON it receives.
pub fn parse_update(raw: Value) -> Result<TelegramUpdate, serde_json::Error> {
    let u: WireUpdate = serde_json::from_value(raw)?;
    Ok(TelegramUpdate {
        update_id: u.update_id,
        message: u.message.map(incoming),
        callback_query: u.callback_query.map(|q| TelegramCallbackQuery {
            id: q.id,
            from: q.from,
            data: q.data,
            chat: q.message.as_ref().map(|m| m.chat.clone()),
            message_id: q.message.map(|m| m.message_id),
        }),
    })
}

/// The Bot API calls a bot makes. [`BotApiClient`] implements it; fake it in tests.
#[async_trait]
pub trait TelegramClient: Send + Sync {
    async fn send_message(
        &self,
        message: &TelegramMessage,
    ) -> Result<TelegramSendResult, TelegramError>;
    async fn send_voice(&self, voice: &TelegramVoice) -> Result<TelegramSendResult, TelegramError>;
    async fn answer_callback_query(
        &self,
        callback_query_id: &str,
        text: Option<&str>,
    ) -> Result<(), TelegramError>;
    /// Long-polls for updates after `offset`, waiting up to `poll_timeout_seconds`.
    async fn get_updates(
        &self,
        offset: i64,
        poll_timeout_seconds: u64,
    ) -> Result<Vec<TelegramUpdate>, TelegramError>;
    async fn download_file(&self, file_id: &str) -> Result<Vec<u8>, TelegramError>;
    /// Telegram then sends `secret_token` in [`SECRET_TOKEN_HEADER`]: check it with [`is_valid_secret_token`].
    async fn set_webhook(&self, url: &str, secret_token: &str) -> Result<(), TelegramError>;
    async fn delete_webhook(&self) -> Result<(), TelegramError>;
}

#[derive(Debug, Clone)]
pub struct TelegramBotOptions {
    pub token: String,
    /// Default `https://api.telegram.org`.
    pub api_base_url: String,
    /// Default 30 s.
    pub request_timeout: Duration,
    /// Added to a long poll's timeout before giving up on it. Default 10 s.
    pub poll_timeout_grace: Duration,
}

impl TelegramBotOptions {
    pub fn new(token: impl Into<String>) -> Self {
        Self {
            token: token.into(),
            api_base_url: "https://api.telegram.org".into(),
            request_timeout: Duration::from_secs(30),
            poll_timeout_grace: Duration::from_secs(10),
        }
    }
}

/// The Bot API over reqwest. The options are checked here, so a missing token stops the application at startup.
pub struct BotApiClient {
    http: reqwest::Client,
    base: String,
    options: TelegramBotOptions,
}

#[derive(Deserialize)]
struct WireSent {
    message_id: i64,
    date: i64,
}

#[derive(Deserialize)]
struct WireResponse<T> {
    ok: Option<bool>,
    result: Option<T>,
    error_code: Option<u16>,
    description: Option<String>,
    parameters: Option<WireParameters>,
}

#[derive(Deserialize)]
struct WireParameters {
    retry_after: Option<u64>,
}

impl BotApiClient {
    pub fn new(options: TelegramBotOptions) -> Result<Self, TelegramError> {
        let invalid = |m: &str| Err(TelegramError::invalid("telegramClient", m));
        if options.token.trim().is_empty() {
            return invalid("The Telegram bot token is required.");
        }
        if reqwest::Url::parse(&options.api_base_url).is_err() {
            return invalid("The Telegram apiBaseUrl must be an absolute URL.");
        }
        if options.request_timeout.is_zero() {
            return invalid("The Telegram requestTimeout must be positive.");
        }
        Ok(Self {
            http: reqwest::Client::new(),
            base: options.api_base_url.trim_end_matches('/').to_owned(),
            options,
        })
    }

    fn unreachable(method: &str, error: reqwest::Error) -> TelegramError {
        let reason = if error.is_timeout() {
            "timed out".to_owned()
        } else {
            error.without_url().to_string()
        };
        TelegramError::new(
            method,
            format!("Could not reach the Telegram Bot API: {reason}"),
            false,
        )
    }

    async fn call<T: DeserializeOwned>(
        &self,
        method: &str,
        request: reqwest::RequestBuilder,
        timeout: Duration,
    ) -> Result<T, TelegramError> {
        let response = request
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| Self::unreachable(method, e))?;
        let status = response.status().as_u16();
        let payload: WireResponse<T> = response.json().await.map_err(|_| TelegramError {
            error_code: Some(status),
            ..TelegramError::new(
                method,
                format!("Telegram returned a body that is not a Bot API response (HTTP {status})."),
                false,
            )
        })?;
        if payload.ok != Some(true) {
            let code = payload.error_code.unwrap_or(status);
            let description = payload
                .description
                .filter(|d| !d.trim().is_empty())
                .unwrap_or("(no description)".into());
            return Err(TelegramError {
                error_code: Some(code),
                retry_after_seconds: payload.parameters.and_then(|p| p.retry_after),
                ..TelegramError::new(
                    method,
                    format!(
                        "Telegram rejected {method} with error {code}: {}",
                        description.trim()
                    ),
                    is_permanent_telegram_error(Some(code)),
                )
            });
        }
        payload.result.ok_or_else(|| {
            TelegramError::new(
                method,
                "Telegram reported success but returned no result.",
                false,
            )
        })
    }

    async fn post<T: DeserializeOwned>(
        &self,
        method: &str,
        body: Value,
    ) -> Result<T, TelegramError> {
        let request = self.http.post(self.url(method)).json(&body);
        self.call(method, request, self.options.request_timeout)
            .await
    }

    fn url(&self, method: &str) -> String {
        format!("{}/bot{}/{method}", self.base, self.options.token)
    }

    fn sent(chat_id: &ChatId, wire: WireSent) -> TelegramSendResult {
        TelegramSendResult {
            chat_id: chat_id.clone(),
            message_id: wire.message_id,
            sent_at: time(wire.date),
        }
    }
}

#[async_trait]
impl TelegramClient for BotApiClient {
    async fn send_message(
        &self,
        message: &TelegramMessage,
    ) -> Result<TelegramSendResult, TelegramError> {
        let wire = self.post("sendMessage", message.to_request()).await?;
        Ok(Self::sent(&message.chat_id, wire))
    }

    async fn send_voice(&self, voice: &TelegramVoice) -> Result<TelegramSendResult, TelegramError> {
        let file = reqwest::multipart::Part::bytes(voice.audio.clone())
            .file_name("voice.ogg")
            .mime_str("audio/ogg")
            .expect("valid mime");
        let mut form = reqwest::multipart::Form::new()
            .text("chat_id", voice.chat_id.to_string())
            .part("voice", file);
        if let Some(duration) = voice.duration_seconds {
            form = form.text("duration", (duration.ceil() as u64).to_string());
        }
        if let Some(caption) = voice.caption.clone().filter(|c| !c.is_empty()) {
            form = form.text("caption", caption);
        }
        let request = self.http.post(self.url("sendVoice")).multipart(form);
        let wire = self
            .call("sendVoice", request, self.options.request_timeout)
            .await?;
        Ok(Self::sent(&voice.chat_id, wire))
    }

    async fn answer_callback_query(
        &self,
        callback_query_id: &str,
        text: Option<&str>,
    ) -> Result<(), TelegramError> {
        if callback_query_id.trim().is_empty() {
            return Err(TelegramError::invalid(
                "answerCallbackQuery",
                "The callback query id is required.",
            ));
        }
        let mut body = json!({ "callback_query_id": callback_query_id });
        if let Some(text) = text {
            body["text"] = json!(text);
        }
        self.post::<bool>("answerCallbackQuery", body)
            .await
            .map(drop)
    }

    async fn get_updates(
        &self,
        offset: i64,
        poll_timeout_seconds: u64,
    ) -> Result<Vec<TelegramUpdate>, TelegramError> {
        let request = self
            .http
            .post(self.url("getUpdates"))
            .json(&json!({ "offset": offset, "timeout": poll_timeout_seconds }));
        let timeout = Duration::from_secs(poll_timeout_seconds) + self.options.poll_timeout_grace;
        let updates: Vec<Value> = self.call("getUpdates", request, timeout).await?;
        updates
            .into_iter()
            .map(|u| {
                parse_update(u).map_err(|e| {
                    TelegramError::new(
                        "getUpdates",
                        format!("Telegram returned an update that doesn't parse: {e}"),
                        false,
                    )
                })
            })
            .collect()
    }

    async fn download_file(&self, file_id: &str) -> Result<Vec<u8>, TelegramError> {
        if file_id.trim().is_empty() {
            return Err(TelegramError::invalid(
                "getFile",
                "The file id is required.",
            ));
        }
        #[derive(Deserialize)]
        struct File {
            file_path: Option<String>,
        }
        let file: File = self.post("getFile", json!({ "file_id": file_id })).await?;
        let Some(path) = file.file_path else {
            return Err(TelegramError::invalid(
                "getFile",
                format!("Telegram returned no file path for file id '{file_id}'."),
            ));
        };
        let url = format!("{}/file/bot{}/{path}", self.base, self.options.token);
        let response = self
            .http
            .get(url)
            .timeout(self.options.request_timeout)
            .send()
            .await
            .map_err(|e| Self::unreachable("getFile", e))?;
        let status = response.status().as_u16();
        if !response.status().is_success() {
            return Err(TelegramError {
                error_code: Some(status),
                ..TelegramError::new(
                    "getFile",
                    format!("Downloading file '{file_id}' failed with HTTP {status}."),
                    is_permanent_telegram_error(Some(status)),
                )
            });
        }
        Ok(response
            .bytes()
            .await
            .map_err(|e| Self::unreachable("getFile", e))?
            .to_vec())
    }

    async fn set_webhook(&self, url: &str, secret_token: &str) -> Result<(), TelegramError> {
        if secret_token.trim().is_empty() {
            return Err(TelegramError::invalid(
                "setWebhook",
                "The webhook secret token is required.",
            ));
        }
        let url = reqwest::Url::parse(url).map_err(|e| {
            TelegramError::invalid("setWebhook", format!("Invalid webhook url: {e}"))
        })?;
        self.post::<bool>(
            "setWebhook",
            json!({ "url": url.as_str(), "secret_token": secret_token }),
        )
        .await
        .map(drop)
    }

    async fn delete_webhook(&self) -> Result<(), TelegramError> {
        self.post::<bool>("deleteWebhook", json!({}))
            .await
            .map(drop)
    }
}

/// Several bots by name (case-insensitive), for an application that runs more than one.
pub struct TelegramBots(HashMap<String, Arc<dyn TelegramClient>>);

impl TelegramBots {
    pub fn new(
        bots: impl IntoIterator<Item = (String, TelegramBotOptions)>,
    ) -> Result<Self, TelegramError> {
        bots.into_iter()
            .map(|(name, options)| {
                let client: Arc<dyn TelegramClient> = Arc::new(BotApiClient::new(options)?);
                Ok((name.to_lowercase(), client))
            })
            .collect::<Result<_, _>>()
            .map(Self)
    }

    /// The bot under `name`, or [`DEFAULT_BOT`] with `None`.
    pub fn get(&self, name: Option<&str>) -> Result<Arc<dyn TelegramClient>, TelegramError> {
        let name = name.unwrap_or(DEFAULT_BOT);
        self.0.get(&name.to_lowercase()).cloned().ok_or_else(|| {
            TelegramError::invalid(
                "getClient",
                format!("No Telegram bot is configured under '{name}'."),
            )
        })
    }
}

/// Escapes the characters MarkdownV2 reserves.
pub fn escape_markdown_v2(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if "_*[]()~`>#+-=|{}.!\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

pub fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// A command and its argument
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotCommand {
    /// Lowercase, without the `/` and the `@bot` suffix.
    pub command: String,
    pub argument: Option<String>,
}

/// `/remind@my_bot 9am water` → `remind` with `9am water`; `None` for text that isn't a command.
pub fn parse_command(text: &str) -> Option<BotCommand> {
    let trimmed = text.trim_start();
    let rest = trimmed.strip_prefix('/')?;
    let (token, argument) = match rest.split_once(' ') {
        Some((token, argument)) => (token, argument.trim()),
        None => (rest, ""),
    };
    let token = token.split('@').next().unwrap_or_default();
    if token.is_empty() {
        return None;
    }
    Some(BotCommand {
        command: token.to_lowercase(),
        argument: (!argument.is_empty()).then(|| argument.to_owned()),
    })
}

/// Compares the webhook's secret header in constant time; a missing header or secret fails closed.
pub fn is_valid_secret_token(header: Option<&str>, secret: Option<&str>) -> bool {
    match (header, secret) {
        (Some(h), Some(s)) if !h.is_empty() && !s.is_empty() => {
            h.as_bytes().ct_eq(s.as_bytes()).into()
        }
        _ => false,
    }
}
