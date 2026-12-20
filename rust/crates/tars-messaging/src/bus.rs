use crate::{
    CloudEventsFormat, EventDefinition, EventEnvelope, EventFormat, MessagingError, Result,
    TarsFormat, matches_topic, routing_key,
};
use async_trait::async_trait;
use futures::future::{BoxFuture, try_join_all};
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// What a transport puts on the broker.
#[derive(Debug, Clone)]
pub struct OutgoingMessage {
    pub event_id: String,
    /// The exchange (RabbitMQ) or topic (Kafka).
    pub name: String,
    pub version: u32,
    pub occurred_at: String,
    pub keyed: bool,
    pub routing_key: String,
    pub content_type: String,
    pub body: String,
}

/// What a transport hands to the bus.
#[derive(Debug, Clone)]
pub struct IncomingMessage {
    pub content_type: String,
    pub body: String,
}

/// What a service consumes: an event, and for a keyed one the full key pattern it wants (`None`: every key).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Binding {
    pub name: String,
    pub keyed: bool,
    pub pattern: Option<String>,
}

/// The bus's entry point for a delivery: `Ok` to acknowledge, `Err` (after every retry) to dead-letter.
pub type Deliver = Arc<dyn Fn(IncomingMessage) -> BoxFuture<'static, Result<()>> + Send + Sync>;

/// A broker, seen from the bus.
#[async_trait]
pub trait Transport: Send + Sync {
    /// Whether the broker filters by routing key. One that doesn't (Kafka) refuses keyed events at startup.
    fn keyed_routing(&self) -> bool;
    async fn publish(&self, message: OutgoingMessage) -> Result<()>;
    async fn start(&self, bindings: Vec<Binding>, deliver: Deliver) -> Result<()>;
    async fn close(&self) -> Result<()>;
}

/// Who publishes, in which format, and how failures are retried.
#[derive(Clone)]
pub struct BusOptions {
    /// `{application}/{area}`: `pandora/orders`.
    pub source: String,
    /// Default: the Tars envelope.
    pub format: Arc<dyn EventFormat>,
    /// What consumers read. Default: Tars envelope and CloudEvents.
    pub formats: Vec<Arc<dyn EventFormat>>,
    /// Attempts after the first before dead-lettering. Default 3.
    pub retries: u32,
    /// Before the first retry, doubled each time. Default 200 ms.
    pub retry_delay: Duration,
}

impl BusOptions {
    pub fn new(source: impl Into<String>) -> Self {
        Self {
            source: source.into(),
            format: Arc::new(TarsFormat),
            formats: vec![Arc::new(TarsFormat), Arc::new(CloudEventsFormat)],
            retries: 3,
            retry_delay: Duration::from_millis(200),
        }
    }
}

/// Per-publish options.
#[derive(Debug, Clone, Default)]
pub struct PublishOptions {
    /// The routing suffix of a keyed event.
    pub key: Option<String>,
    /// Default: the current tenant.
    pub tenant_key: Option<String>,
    pub headers: BTreeMap<String, String>,
}

type Handler = Arc<dyn Fn(EventEnvelope) -> BoxFuture<'static, Result<()>> + Send + Sync>;

struct Subscription {
    name: String,
    keyed: bool,
    pattern: Option<String>,
    handler: Handler,
}

/// The bus. Cheap to clone.
#[derive(Clone)]
pub struct Bus {
    transport: Arc<dyn Transport>,
    options: Arc<BusOptions>,
    subscriptions: Arc<Mutex<Vec<Arc<Subscription>>>>,
}

impl Bus {
    pub fn new(transport: Arc<dyn Transport>, options: BusOptions) -> Self {
        Self {
            transport,
            options: Arc::new(options),
            subscriptions: Arc::default(),
        }
    }

    /// The envelope of an event published now, with the current correlation id and tenant.
    pub fn envelope<T: Serialize>(
        &self,
        event: &EventDefinition,
        data: &T,
        options: &PublishOptions,
    ) -> Result<EventEnvelope> {
        if event.keyed != options.key.is_some() {
            let why = if event.keyed {
                "is keyed: publish it with a key"
            } else {
                "is broadcast: it takes no key"
            };
            return Err(MessagingError::InvalidEvent(format!(
                "{} {why}",
                event.name
            )));
        }
        Ok(EventEnvelope {
            id: uuid::Uuid::now_v7().to_string(),
            name: event.name.clone(),
            version: event.version,
            occurred_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            source: self.options.source.clone(),
            correlation_id: tars_context::correlation_id(),
            tenant_key: options
                .tenant_key
                .clone()
                .or_else(tars_multitenancy::current_tenant),
            routing_key: routing_key(&event.name, options.key.as_deref())?,
            headers: options.headers.clone(),
            data: serde_json::to_value(data)
                .map_err(|e| MessagingError::InvalidEvent(e.to_string()))?,
        })
    }

    /// The message an envelope becomes in this event's format: what the outbox stores and the relay sends.
    pub fn message(
        &self,
        event: &EventDefinition,
        envelope: &EventEnvelope,
    ) -> Result<OutgoingMessage> {
        let format = event
            .format
            .clone()
            .unwrap_or_else(|| self.options.format.clone());
        Ok(OutgoingMessage {
            event_id: envelope.id.clone(),
            name: envelope.name.clone(),
            version: envelope.version,
            occurred_at: envelope.occurred_at.clone(),
            keyed: event.keyed,
            routing_key: envelope.routing_key.clone(),
            content_type: format.content_type().to_owned(),
            body: format.write(envelope)?,
        })
    }

    pub async fn publish<T: Serialize>(
        &self,
        event: &EventDefinition,
        data: &T,
        options: PublishOptions,
    ) -> Result<()> {
        if event.keyed && !self.transport.keyed_routing() {
            return Err(MessagingError::InvalidEvent(format!(
                "this broker can't route keyed events ({})",
                event.name
            )));
        }
        let envelope = self.envelope(event, data, &options)?;
        self.transport
            .publish(self.message(event, &envelope)?)
            .await
    }

    /// Handles an event. `pattern`, for a keyed event, is relative to its name (`agenda.#`). Before [`Bus::start`].
    pub fn subscribe<T, F, Fut>(
        &self,
        event: &EventDefinition,
        pattern: Option<&str>,
        handler: F,
    ) -> Result<()>
    where
        T: DeserializeOwned + Send + 'static,
        F: Fn(T, EventEnvelope) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = std::result::Result<(), Box<dyn std::error::Error + Send + Sync>>>
            + Send
            + 'static,
    {
        if pattern.is_some() && !event.keyed {
            return Err(MessagingError::InvalidEvent(format!(
                "{} is broadcast: it takes no pattern",
                event.name
            )));
        }
        let handler = Arc::new(handler);
        let handler: Handler = Arc::new(move |envelope: EventEnvelope| {
            let handler = handler.clone();
            Box::pin(async move {
                let data: T = serde_json::from_value(envelope.data.clone())
                    .map_err(|e| MessagingError::InvalidMessage(e.to_string()))?;
                handler(data, envelope)
                    .await
                    .map_err(|e| MessagingError::Handler(e.to_string()))
            })
        });
        self.subscriptions
            .lock()
            .unwrap()
            .push(Arc::new(Subscription {
                name: event.name.clone(),
                keyed: event.keyed,
                pattern: pattern.map(|p| format!("{}.{}", event.name, p.trim().trim_matches('.'))),
                handler,
            }));
        Ok(())
    }

    /// Starts consuming what was subscribed.
    pub async fn start(&self) -> Result<()> {
        let subscriptions = self.subscriptions.lock().unwrap().clone();
        if !self.transport.keyed_routing()
            && let Some(keyed) = subscriptions.iter().find(|s| s.keyed)
        {
            return Err(MessagingError::InvalidEvent(format!(
                "this broker can't filter by routing key: {} is keyed (spec/events.md)",
                keyed.name
            )));
        }
        let mut bindings: Vec<Binding> = Vec::new();
        for s in &subscriptions {
            let binding = Binding {
                name: s.name.clone(),
                keyed: s.keyed,
                pattern: s.pattern.clone(),
            };
            if !bindings.contains(&binding) {
                bindings.push(binding);
            }
        }
        let readers: HashMap<String, Arc<dyn EventFormat>> = self
            .options
            .formats
            .iter()
            .map(|f| (f.content_type().to_owned(), f.clone()))
            .collect();
        let (retries, delay) = (self.options.retries, self.options.retry_delay);
        let deliver: Deliver = Arc::new(move |message: IncomingMessage| {
            let readers = readers.clone();
            let subscriptions = subscriptions.clone();
            Box::pin(async move {
                let content_type = message
                    .content_type
                    .split(';')
                    .next()
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                let reader = readers
                    .get(&content_type)
                    .ok_or(MessagingError::UnknownFormat(content_type))?;
                let event = reader.read(&message.body)?;
                let matching: Vec<_> = subscriptions
                    .iter()
                    .filter(|s| {
                        s.name == event.name
                            && s.pattern
                                .as_ref()
                                .is_none_or(|p| matches_topic(p, &event.routing_key))
                    })
                    .cloned()
                    .collect();
                let context = tars_context::from_headers(|n| {
                    (n == tars_context::CORRELATION_HEADER)
                        .then_some(event.correlation_id.as_deref())
                        .flatten()
                });
                let run = try_join_all(
                    matching
                        .iter()
                        .map(|s| handle(s.handler.clone(), event.clone(), retries, delay)),
                );
                let run = tars_context::scope(context, run);
                match event.tenant_key.clone() {
                    Some(tenant) => tars_multitenancy::scope(tenant, run).await.map(drop),
                    None => run.await.map(drop),
                }
            })
        });
        self.transport.start(bindings, deliver).await
    }

    pub async fn close(&self) -> Result<()> {
        self.transport.close().await
    }
}

async fn handle(
    handler: Handler,
    event: EventEnvelope,
    retries: u32,
    delay: Duration,
) -> Result<()> {
    let mut attempt = 0;
    loop {
        match handler(event.clone()).await {
            Ok(()) => return Ok(()),
            Err(error) if attempt >= retries => {
                eprintln!(
                    "tars-messaging: {} ({}) failed for good: {error}",
                    event.name, event.id
                );
                return Err(error);
            }
            Err(_) => {
                tokio::time::sleep(delay * 2u32.pow(attempt)).await;
                attempt += 1;
            }
        }
    }
}

/// A transport inside the process, for tests and the modules of one process: publishing delivers at once, and what
/// fails for good lands in [`MemoryTransport::dead_letters`].
#[derive(Default)]
pub struct MemoryTransport {
    state: Mutex<(Vec<Binding>, Option<Deliver>)>,
    dead_letters: Mutex<Vec<OutgoingMessage>>,
    published: Mutex<Vec<OutgoingMessage>>,
}

impl MemoryTransport {
    pub fn dead_letters(&self) -> Vec<OutgoingMessage> {
        self.dead_letters.lock().unwrap().clone()
    }
    pub fn published(&self) -> Vec<OutgoingMessage> {
        self.published.lock().unwrap().clone()
    }
}

#[async_trait]
impl Transport for MemoryTransport {
    fn keyed_routing(&self) -> bool {
        true
    }

    async fn publish(&self, message: OutgoingMessage) -> Result<()> {
        self.published.lock().unwrap().push(message.clone());
        let (bound, deliver) = {
            let state = self.state.lock().unwrap();
            let bound = state.0.iter().any(|b| {
                b.name == message.name
                    && b.pattern
                        .as_ref()
                        .is_none_or(|p| matches_topic(p, &message.routing_key))
            });
            (bound, state.1.clone())
        };
        if let (true, Some(deliver)) = (bound, deliver)
            && deliver(IncomingMessage {
                content_type: message.content_type.clone(),
                body: message.body.clone(),
            })
            .await
            .is_err()
        {
            self.dead_letters.lock().unwrap().push(message);
        }
        Ok(())
    }

    async fn start(&self, bindings: Vec<Binding>, deliver: Deliver) -> Result<()> {
        *self.state.lock().unwrap() = (bindings, Some(deliver));
        Ok(())
    }

    async fn close(&self) -> Result<()> {
        Ok(())
    }
}
