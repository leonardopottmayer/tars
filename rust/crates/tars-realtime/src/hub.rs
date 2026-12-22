use crate::ports::{Backplane, BoxError, MemoryBackplane, MemoryReplayStore, ReplayStore};
use crate::wire::*;
use chrono::Utc;
use futures::future::BoxFuture;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tars_core::{ErrorType, TarsError};
use tokio::sync::{OnceCell, mpsc};

/// Handles one message type a WebSocket client sends, with the connection's user, tenant and correlation id as the
/// current ones. `Ok` is the `data` of the `tars.ack`; `Err` becomes a `tars.error`.
pub type RealtimeHandler = Arc<
    dyn Fn(RealtimeRequest, RealtimeConnection) -> BoxFuture<'static, Result<Value, TarsError>>
        + Send
        + Sync,
>;

/// Timings and limits; the defaults are the spec's.
#[derive(Debug, Clone)]
pub struct RealtimeOptions {
    /// A heartbeat (SSE) or ping (WebSocket) after this long. Default 15 s.
    pub heartbeat: Duration,
    /// The reconnection delay an event stream tells the client. Default 3000 ms.
    pub retry_ms: u64,
    /// The largest WebSocket message a client may send. Default 64 KiB.
    pub max_message_bytes: usize,
    /// A connection with more than this many messages waiting to be written is ended (`1013`), and reconnects.
    /// Default 1000.
    // ponytail: counts messages, not bytes (Node: 1 MiB buffered). Count bytes if payloads vary wildly in size.
    pub max_queued_messages: usize,
}

impl Default for RealtimeOptions {
    fn default() -> Self {
        Self {
            heartbeat: Duration::from_secs(15),
            retry_ms: 3000,
            max_message_bytes: 64 * 1024,
            max_queued_messages: 1000,
        }
    }
}

struct ConnectionInner {
    id: String,
    tenant: Option<String>,
    user: Option<String>,
    groups: Mutex<HashSet<String>>,
    /// Taken on close, which ends the receiver.
    sender: Mutex<Option<mpsc::Sender<RealtimeMessage>>>,
    /// Set when the connection fell too far behind: its stream ends and the client reconnects.
    behind: AtomicBool,
    hub: std::sync::Weak<HubInner>,
}

/// A client connected to this instance.
#[derive(Clone)]
pub struct RealtimeConnection(Arc<ConnectionInner>);

impl RealtimeConnection {
    pub fn id(&self) -> &str {
        &self.0.id
    }
    pub fn tenant(&self) -> Option<&str> {
        self.0.tenant.as_deref()
    }
    pub fn user(&self) -> Option<&str> {
        self.0.user.as_deref()
    }
    pub fn is_in_group(&self, group: &str) -> bool {
        self.0.groups.lock().unwrap().contains(group)
    }
    /// Panics on an empty name.
    pub fn join(&self, group: &str) {
        assert!(!group.is_empty(), "A group name is a non-empty string.");
        self.0.groups.lock().unwrap().insert(group.into());
    }
    pub fn leave(&self, group: &str) {
        self.0.groups.lock().unwrap().remove(group);
    }
    /// Whether it was ended for falling too far behind.
    pub fn is_behind(&self) -> bool {
        self.0.behind.load(Ordering::Relaxed)
    }
    /// Removes it from the hub: no more messages reach it.
    pub fn close(&self) {
        if let Some(hub) = self.0.hub.upgrade() {
            hub.connections.lock().unwrap().remove(&self.0.id);
        }
        self.0.sender.lock().unwrap().take();
    }
    pub fn matches(&self, target: &RealtimeTarget) -> bool {
        target.matches(self.id(), self.tenant(), self.user(), |g| {
            self.is_in_group(g)
        })
    }
}

struct HubInner {
    backplane: Arc<dyn Backplane>,
    replay: Arc<dyn ReplayStore>,
    handlers: HashMap<String, RealtimeHandler>,
    options: RealtimeOptions,
    connections: Mutex<HashMap<String, RealtimeConnection>>,
    subscribed: OnceCell<()>,
}

/// The connections of this instance and the publisher: a message goes out through the backplane, and every message
/// the backplane delivers (this instance's own included) is kept for reconnects and written to the connections it
/// reaches.
#[derive(Clone)]
pub struct RealtimeHub(Arc<HubInner>);

/// Builds a [`RealtimeHub`]: `RealtimeHub::builder().handle("chat.send-message", handler).build()`.
pub struct RealtimeHubBuilder {
    backplane: Arc<dyn Backplane>,
    replay: Arc<dyn ReplayStore>,
    handlers: HashMap<String, RealtimeHandler>,
    options: RealtimeOptions,
}

impl RealtimeHubBuilder {
    /// Default [`MemoryBackplane`]: one instance.
    pub fn backplane(mut self, backplane: Arc<dyn Backplane>) -> Self {
        self.backplane = backplane;
        self
    }
    /// Default [`MemoryReplayStore`].
    pub fn replay(mut self, replay: Arc<dyn ReplayStore>) -> Self {
        self.replay = replay;
        self
    }
    pub fn options(mut self, options: RealtimeOptions) -> Self {
        self.options = options;
        self
    }

    /// Handles the WebSocket requests of `kind`. Panics on a name that isn't a message name or is in the `tars` area:
    /// a typo stops the application at startup.
    pub fn handle<F, Fut>(mut self, kind: &str, handler: F) -> Self
    where
        F: Fn(RealtimeRequest, RealtimeConnection) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Value, TarsError>> + Send + 'static,
    {
        assert!(
            is_valid_type(kind) && !is_reserved(kind),
            "'{kind}' can't be handled: a message name is lowercase segments joined by dots, like 'chat.send-message', and the 'tars' area is reserved."
        );
        self.handlers.insert(
            kind.into(),
            Arc::new(move |request, connection| Box::pin(handler(request, connection))),
        );
        self
    }

    pub fn build(self) -> RealtimeHub {
        RealtimeHub(Arc::new(HubInner {
            backplane: self.backplane,
            replay: self.replay,
            handlers: self.handlers,
            options: self.options,
            connections: Mutex::default(),
            subscribed: OnceCell::new(),
        }))
    }
}

/// What a reconnect is sent first: the messages it missed, or a reset to the newest kept id.
#[derive(Debug, Clone, PartialEq)]
pub enum Replay {
    Messages(Vec<RealtimeMessage>),
    Reset { newest_id: Option<String> },
}

impl RealtimeHub {
    pub fn builder() -> RealtimeHubBuilder {
        RealtimeHubBuilder {
            backplane: Arc::new(MemoryBackplane::default()),
            replay: Arc::new(MemoryReplayStore::default()),
            handlers: HashMap::new(),
            options: RealtimeOptions::default(),
        }
    }

    pub fn options(&self) -> &RealtimeOptions {
        &self.0.options
    }

    /// Subscribes to the backplane, once. [`RealtimeHub::publish`] calls it; call it at startup on an instance that
    /// only delivers.
    pub async fn start(&self) -> Result<(), BoxError> {
        self.0
            .subscribed
            .get_or_try_init(|| async {
                let hub = Arc::downgrade(&self.0);
                let deliver = Arc::new(move |envelope| {
                    if let Some(hub) = hub.upgrade() {
                        RealtimeHub(hub).deliver(envelope);
                    }
                });
                self.0.backplane.subscribe(deliver).await
            })
            .await
            .map(drop)
    }

    /// Publishes a message of version 1, with a new id and the current time, to the connections `target` reaches on
    /// every instance.
    pub async fn publish(
        &self,
        target: RealtimeTarget,
        kind: &str,
        data: Value,
    ) -> Result<RealtimeMessage, BoxError> {
        let message = RealtimeMessage {
            id: uuid::Uuid::now_v7().to_string(),
            kind: kind.into(),
            version: 1,
            timestamp: timestamp_of(Utc::now()),
            data,
        };
        self.publish_message(target, message).await
    }

    /// Publishes a message built by the caller (an event's id, version and time).
    pub async fn publish_message(
        &self,
        target: RealtimeTarget,
        message: RealtimeMessage,
    ) -> Result<RealtimeMessage, BoxError> {
        if !is_valid_type(&message.kind) {
            return Err(format!(
                "'{}' is not a message name (spec/events.md): lowercase segments joined by dots, like 'orders.order-paid'.",
                message.kind
            )
            .into());
        }
        if message.version < 1 {
            return Err("A message version is an integer from 1.".into());
        }
        self.start().await?;
        let envelope = RealtimeEnvelope { target, message };
        self.0.backplane.publish(&envelope).await?;
        Ok(envelope.message)
    }

    /// Called for every message the backplane delivers: kept for reconnects and written to the connections it reaches.
    pub fn deliver(&self, envelope: RealtimeEnvelope) {
        self.0.replay.add(envelope.clone());
        let connections: Vec<_> = self
            .0
            .connections
            .lock()
            .unwrap()
            .values()
            .cloned()
            .collect();
        for connection in connections {
            if !connection.matches(&envelope.target) {
                continue;
            }
            let sent = connection
                .0
                .sender
                .lock()
                .unwrap()
                .as_ref()
                .map(|s| s.try_send(envelope.message.clone()).is_ok());
            if sent == Some(false) {
                connection.0.behind.store(true, Ordering::Relaxed);
                connection.close();
            }
        }
    }

    /// Opens a connection: from now on the receiver gets every message it matches. It ends when the connection is
    /// closed or falls behind.
    pub fn connect(
        &self,
        tenant: Option<String>,
        user: Option<String>,
    ) -> (RealtimeConnection, mpsc::Receiver<RealtimeMessage>) {
        let (sender, receiver) = mpsc::channel(self.0.options.max_queued_messages.max(1));
        let connection = RealtimeConnection(Arc::new(ConnectionInner {
            id: uuid::Uuid::new_v4().to_string(),
            tenant,
            user,
            groups: Mutex::default(),
            sender: Mutex::new(Some(sender)),
            behind: AtomicBool::new(false),
            hub: Arc::downgrade(&self.0),
        }));
        self.0
            .connections
            .lock()
            .unwrap()
            .insert(connection.0.id.clone(), connection.clone());
        (connection, receiver)
    }

    /// What a connection that reconnects with `last_event_id` is sent first.
    pub fn replay(&self, connection: &RealtimeConnection, last_event_id: &str) -> Replay {
        let kept = self.0.replay.after(last_event_id);
        if !kept.found {
            return Replay::Reset {
                newest_id: kept.newest_id,
            };
        }
        Replay::Messages(
            kept.messages
                .into_iter()
                .filter(|e| connection.matches(&e.target))
                .map(|e| e.message)
                .collect(),
        )
    }

    /// Handles a client's text frame: the reply frame to send, if any. Run it with the connection's user, tenant and
    /// context as the current ones (the WebSocket endpoint does).
    pub async fn handle(&self, text: &str, connection: &RealtimeConnection) -> Option<String> {
        let request = match parse_request(text) {
            Ok(request) => request,
            Err(error) => return Some(error_frame(None, &error)),
        };
        let handler = (!is_reserved(&request.kind))
            .then(|| self.0.handlers.get(&request.kind))
            .flatten();
        let Some(handler) = handler else {
            let error = TarsError::new(
                ErrorType::NotFound,
                codes::UNKNOWN_MESSAGE,
                "The message type is not handled.",
            );
            return Some(error_frame(request.id.as_deref(), &error));
        };
        let id = request.id.clone();
        match handler(request, connection.clone()).await {
            Ok(data) => id.map(|id| ack_frame(&id, data)),
            Err(error) => Some(error_frame(id.as_deref(), &error)),
        }
    }
}
