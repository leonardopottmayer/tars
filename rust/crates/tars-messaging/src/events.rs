use crate::{EventFormat, MessagingError, Result};
use std::sync::Arc;

fn is_segment(s: &str) -> bool {
    !s.is_empty()
        && s.split('-').all(|w| {
            !w.is_empty()
                && w.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

/// Two or more `.` segments of lowercase words and digits joined by `-`.
pub fn is_event_name(name: &str) -> bool {
    name.split('.').count() >= 2 && name.split('.').all(is_segment)
}

/// The routing key: the name, or `{name}.{suffix}` for a keyed event (suffix trimmed of dots, not empty, no
/// wildcard or space).
pub fn routing_key(name: &str, suffix: Option<&str>) -> Result<String> {
    let Some(suffix) = suffix else {
        return Ok(name.to_owned());
    };
    let trimmed = suffix.trim().trim_matches('.');
    if trimmed.is_empty() {
        return Err(MessagingError::InvalidEvent(format!(
            "a keyed event ({name}) needs a routing suffix"
        )));
    }
    if trimmed.contains(['*', '#']) || trimmed.chars().any(char::is_whitespace) {
        return Err(MessagingError::InvalidEvent(format!(
            "a published routing key can't hold '*', '#' or spaces: '{suffix}'"
        )));
    }
    Ok(format!("{name}.{trimmed}"))
}

/// Whether `key` matches the AMQP topic `pattern`: `*` is exactly one segment, `#` zero or more.
pub fn matches_topic(pattern: &str, key: &str) -> bool {
    fn go(p: &[&str], k: &[&str]) -> bool {
        match p.split_first() {
            None => k.is_empty(),
            Some((&"#", rest)) => go(rest, k) || (!k.is_empty() && go(p, &k[1..])),
            Some((head, rest)) => {
                !k.is_empty() && (*head == "*" || *head == k[0]) && go(rest, &k[1..])
            }
        }
    }
    go(
        &pattern.split('.').collect::<Vec<_>>(),
        &key.split('.').collect::<Vec<_>>(),
    )
}

/// An event's identity on the wire: name, version, routing kind and, optionally, its own format.
#[derive(Clone)]
pub struct EventDefinition {
    pub name: String,
    pub version: u32,
    pub keyed: bool,
    pub format: Option<Arc<dyn EventFormat>>,
}

impl EventDefinition {
    /// A broadcast event, version 1. Fails for a name the spec refuses (declare events at startup: fail fast).
    pub fn new(name: impl Into<String>) -> Result<Self> {
        let name = name.into();
        if !is_event_name(&name) {
            return Err(MessagingError::InvalidEvent(format!(
                "'{name}' is not a valid event name (spec/events.md)"
            )));
        }
        Ok(Self {
            name,
            version: 1,
            keyed: false,
            format: None,
        })
    }

    pub fn version(mut self, version: u32) -> Self {
        assert!(version >= 1, "event versions start at 1");
        self.version = version;
        self
    }

    /// A keyed event: published with a routing suffix, subscribed with a pattern.
    pub fn keyed(mut self) -> Self {
        self.keyed = true;
        self
    }

    /// This event's wire format, over the bus's default.
    pub fn format(mut self, format: Arc<dyn EventFormat>) -> Self {
        self.format = Some(format);
        self
    }
}
