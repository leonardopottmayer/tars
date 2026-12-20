use crate::{MessagingError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

/// An event as Tars knows it, whatever the wire format. Times are RFC 3339 strings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventEnvelope {
    pub id: String,
    pub name: String,
    pub version: u32,
    pub occurred_at: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenant_key: Option<String>,
    pub routing_key: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub data: Value,
}

/// How an event is written to and read from the broker.
pub trait EventFormat: Send + Sync {
    fn content_type(&self) -> &str;
    fn write(&self, event: &EventEnvelope) -> Result<String>;
    fn read(&self, body: &str) -> Result<EventEnvelope>;
}

fn invalid(e: impl std::fmt::Display) -> MessagingError {
    MessagingError::InvalidMessage(e.to_string())
}

/// The Tars envelope (`application/vnd.tars.event+json`), the default: it mirrors the outbox row.
pub struct TarsFormat;

impl EventFormat for TarsFormat {
    fn content_type(&self) -> &str {
        "application/vnd.tars.event+json"
    }
    fn write(&self, event: &EventEnvelope) -> Result<String> {
        serde_json::to_string(event).map_err(invalid)
    }
    fn read(&self, body: &str) -> Result<EventEnvelope> {
        serde_json::from_str(body).map_err(invalid)
    }
}

const CLOUD_EVENTS_MEMBERS: [&str; 11] = [
    "specversion",
    "id",
    "type",
    "source",
    "time",
    "datacontenttype",
    "eventversion",
    "correlationid",
    "tenantkey",
    "routingkey",
    "data",
];

/// CloudEvents 1.0, structured mode (`application/cloudevents+json`). Headers become extensions, so a header whose name
/// isn't lowercase letters and digits (or is a reserved member) is refused at publish time.
pub struct CloudEventsFormat;

impl EventFormat for CloudEventsFormat {
    fn content_type(&self) -> &str {
        "application/cloudevents+json"
    }

    fn write(&self, e: &EventEnvelope) -> Result<String> {
        let mut c = Map::new();
        for (k, v) in [
            ("specversion", json!("1.0")),
            ("id", json!(e.id)),
            ("type", json!(e.name)),
            ("source", json!(e.source)),
            ("time", json!(e.occurred_at)),
            ("datacontenttype", json!("application/json")),
            ("eventversion", json!(e.version)),
            ("routingkey", json!(e.routing_key)),
        ] {
            c.insert(k.into(), v);
        }
        if let Some(v) = &e.correlation_id {
            c.insert("correlationid".into(), json!(v));
        }
        if let Some(v) = &e.tenant_key {
            c.insert("tenantkey".into(), json!(v));
        }
        for (name, value) in &e.headers {
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                || CLOUD_EVENTS_MEMBERS.contains(&name.as_str())
            {
                return Err(MessagingError::InvalidEvent(format!(
                    "the header '{name}' can't be a CloudEvents extension"
                )));
            }
            c.insert(name.clone(), json!(value));
        }
        c.insert("data".into(), e.data.clone());
        serde_json::to_string(&c).map_err(invalid)
    }

    fn read(&self, body: &str) -> Result<EventEnvelope> {
        let c: Map<String, Value> = serde_json::from_str(body).map_err(invalid)?;
        let text = |k: &str| c.get(k).and_then(Value::as_str).map(str::to_owned);
        let required =
            |k: &str| text(k).ok_or_else(|| invalid(format!("CloudEvent without '{k}'")));
        let name = required("type")?;
        Ok(EventEnvelope {
            id: required("id")?,
            version: c.get("eventversion").and_then(Value::as_u64).unwrap_or(1) as u32,
            occurred_at: required("time")?,
            source: required("source")?,
            correlation_id: text("correlationid"),
            tenant_key: text("tenantkey"),
            routing_key: text("routingkey").unwrap_or_else(|| name.clone()),
            headers: c
                .iter()
                .filter(|(k, _)| !CLOUD_EVENTS_MEMBERS.contains(&k.as_str()))
                .map(|(k, v)| {
                    (
                        k.clone(),
                        v.as_str().map_or_else(|| v.to_string(), str::to_owned),
                    )
                })
                .collect(),
            data: c.get("data").cloned().unwrap_or(Value::Null),
            name,
        })
    }
}
