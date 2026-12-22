//! Integration events as spec/events.md says: hand-picked names, integer versions, broadcast or keyed routing with
//! AMQP topic patterns, and the wire formats (the Tars envelope by default, CloudEvents alongside), picked by
//! `content-type` on the consumer. The [`Bus`] publishes with the current correlation id and tenant and runs handlers
//! inside the event's context and tenant, retrying with backoff before the transport dead-letters the message.

mod bus;
mod events;
mod formats;

pub use bus::{
    Binding, Bus, BusOptions, Deliver, IncomingMessage, MemoryTransport, OutgoingMessage,
    PublishOptions, Transport,
};
pub use events::{EventDefinition, is_event_name, matches_topic, routing_key};
pub use formats::{CloudEventsFormat, EventEnvelope, EventFormat, TarsFormat};

/// What can go wrong publishing or consuming.
#[derive(Debug, thiserror::Error)]
pub enum MessagingError {
    #[error("invalid event: {0}")]
    InvalidEvent(String),
    #[error("invalid message: {0}")]
    InvalidMessage(String),
    #[error("no format reads '{0}'")]
    UnknownFormat(String),
    #[error("the handler failed: {0}")]
    Handler(String),
    #[error("transport failed: {0}")]
    Transport(Box<dyn std::error::Error + Send + Sync>),
}

pub type Result<T> = std::result::Result<T, MessagingError>;
