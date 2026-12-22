use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tars_core::{ErrorType, ProblemDetails, TarsError};

pub const SUBPROTOCOL: &str = "tars.v1";
pub const RESET_TYPE: &str = "tars.reset";
pub const SSE_HEARTBEAT: &str = ": ping\n\n";

pub mod codes {
    pub const INVALID_MESSAGE: &str = "Tars.Realtime.InvalidMessage";
    pub const UNKNOWN_MESSAGE: &str = "Tars.Realtime.UnknownMessage";
}

/// What a server pushes over Server-Sent Events and WebSocket (spec/realtime.md). Fields serialize in contract order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RealtimeMessage {
    /// Unique per message; the event id when the message comes from an integration event.
    pub id: String,
    /// The message name, as spec/events.md names an event: `orders.order-paid`.
    #[serde(rename = "type")]
    pub kind: String,
    pub version: u32,
    /// When the fact happened, RFC 3339 in UTC.
    pub timestamp: String,
    #[serde(default)]
    pub data: Value,
}

/// Who receives a message: a connection matches every field that is set; the default reaches every connection.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RealtimeTarget {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection: Option<String>,
}

impl RealtimeTarget {
    pub fn everyone() -> Self {
        Self::default()
    }
    pub fn user(id: impl Into<String>) -> Self {
        Self {
            user: Some(id.into()),
            ..Self::default()
        }
    }
    pub fn group(name: impl Into<String>) -> Self {
        Self {
            group: Some(name.into()),
            ..Self::default()
        }
    }
    pub fn tenant(key: impl Into<String>) -> Self {
        Self {
            tenant: Some(key.into()),
            ..Self::default()
        }
    }

    /// Whether a connection with this tenant, user, id and groups matches every field the target sets.
    pub fn matches(
        &self,
        id: &str,
        tenant: Option<&str>,
        user: Option<&str>,
        in_group: impl Fn(&str) -> bool,
    ) -> bool {
        self.tenant.as_deref().is_none_or(|t| Some(t) == tenant)
            && self.user.as_deref().is_none_or(|u| Some(u) == user)
            && self.group.as_deref().is_none_or(in_group)
            && self.connection.as_deref().is_none_or(|c| c == id)
    }
}

/// A published message and its target, as instances exchange it through the backplane.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RealtimeEnvelope {
    pub target: RealtimeTarget,
    pub message: RealtimeMessage,
}

/// The backplane text: `{"target":{...},"message":{...}}`, absent target fields not written.
pub fn to_backplane(envelope: &RealtimeEnvelope) -> String {
    serde_json::to_string(envelope).expect("envelope serializes")
}

pub fn from_backplane(text: &str) -> Result<RealtimeEnvelope, serde_json::Error> {
    serde_json::from_str(text)
}

/// Whether `kind` is a message name: spec/events.md's event name.
pub fn is_valid_type(kind: &str) -> bool {
    tars_messaging::is_event_name(kind)
}

/// Whether `kind` is in the `tars` area, reserved for this contract.
pub fn is_reserved(kind: &str) -> bool {
    kind.starts_with("tars.")
}

/// An RFC 3339 UTC instant, without a zero fraction: `2026-12-17T13:05:00Z`.
pub fn timestamp_of(time: DateTime<Utc>) -> String {
    time.to_rfc3339_opts(SecondsFormat::AutoSi, true)
}

/// The message as compact JSON, fields in contract order.
pub fn to_json(message: &RealtimeMessage) -> String {
    serde_json::to_string(message).expect("message serializes")
}

/// The Server-Sent Events frame of a message.
pub fn sse_frame(message: &RealtimeMessage) -> String {
    format!(
        "id: {}\nevent: {}\ndata: {}\n\n",
        message.id,
        message.kind,
        to_json(message)
    )
}

/// The first frame of an event stream.
pub fn sse_open(retry_ms: u64) -> String {
    format!("retry: {retry_ms}\n\n")
}

/// The `tars.reset` message: its id is the newest kept one (the next reconnect resumes there), or a new one.
pub fn reset_message(newest_id: Option<&str>, now: DateTime<Utc>) -> RealtimeMessage {
    RealtimeMessage {
        id: newest_id.map_or_else(|| uuid::Uuid::new_v4().to_string(), Into::into),
        kind: RESET_TYPE.into(),
        version: 1,
        timestamp: timestamp_of(now),
        data: Value::Null,
    }
}

/// The SSE frame of a `tars.reset`: its `id:` line is empty when the instance kept nothing.
pub fn sse_reset_frame(newest_id: Option<&str>, now: DateTime<Utc>) -> String {
    let message = reset_message(newest_id, now);
    format!(
        "id: {}\nevent: {RESET_TYPE}\ndata: {}\n\n",
        newest_id.unwrap_or_default(),
        to_json(&message)
    )
}

/// A request a WebSocket client sent: `{ type, id?, data? }`. `data` is `None` when absent, `Some(Null)` for `null`.
#[derive(Debug, Clone, PartialEq)]
pub struct RealtimeRequest {
    pub kind: String,
    pub id: Option<String>,
    pub data: Option<Value>,
}

/// Reads a client's text frame: the request, or a 400 `Tars.Realtime.InvalidMessage`.
pub fn parse_request(text: &str) -> Result<RealtimeRequest, TarsError> {
    let invalid = || {
        TarsError::new(
            ErrorType::Validation,
            codes::INVALID_MESSAGE,
            "The message is not a valid realtime request.",
        )
    };
    let Ok(Value::Object(mut object)) = serde_json::from_str::<Value>(text) else {
        return Err(invalid());
    };
    let kind = match object.remove("type") {
        Some(Value::String(kind)) if is_valid_type(&kind) => kind,
        _ => return Err(invalid()),
    };
    let id = match object.remove("id") {
        None => None,
        Some(Value::String(id)) => Some(id),
        Some(_) => return Err(invalid()),
    };
    Ok(RealtimeRequest {
        kind,
        id,
        data: object.remove("data"),
    })
}

/// The `tars.ack` reply.
pub fn ack_frame(reply_to: &str, data: Value) -> String {
    json!({ "type": "tars.ack", "replyTo": reply_to, "data": data }).to_string()
}

/// The `tars.error` reply: the Problem Details body, without `instance`.
pub fn error_frame(reply_to: Option<&str>, error: &TarsError) -> String {
    let problem = ProblemDetails::from_error(error, None);
    let mut frame = json!({ "type": "tars.error" });
    if let Some(reply_to) = reply_to {
        frame["replyTo"] = json!(reply_to);
    }
    frame["error"] = serde_json::to_value(problem).expect("problem serializes");
    frame.to_string()
}
