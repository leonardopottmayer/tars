//! The transactional outbox and inbox (spec/sql), database-free. An adapter writes the outbox row and claims the inbox
//! row on the transaction that changes the state, so both commit or neither; [`OutboxRelay`] then delivers the outbox
//! to the broker through the adapter's [`OutboxStore`]. Any number of relays can run: each leases different rows.
//! Adapters: `tars-data-postgres`, `tars-data-sqlite`, `tars-data-mysql`, `tars-data-mongodb`.

use async_trait::async_trait;
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tars_messaging::{Bus, EventDefinition, OutgoingMessage, PublishOptions, Transport};

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// The `status` column.
pub const PENDING: i16 = 0;
pub const DISPATCHED: i16 = 1;
pub const DEAD: i16 = 2;

/// What the `headers` column holds: what the row needs to become a broker message again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxHeaders {
    pub content_type: String,
    pub routing_key: String,
    pub keyed: bool,
}

impl OutboxHeaders {
    pub fn of(message: &OutgoingMessage) -> Self {
        Self {
            content_type: message.content_type.clone(),
            routing_key: message.routing_key.clone(),
            keyed: message.keyed,
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("headers serialize")
    }
}

/// A row the relay claimed.
#[derive(Debug, Clone)]
pub struct LeasedMessage {
    /// The row's id, as the adapter stores it.
    pub id: String,
    pub attempts: i32,
    pub message: OutgoingMessage,
}

/// The columns of an outbox row, as an adapter reads them back.
pub struct OutboxRow<'a> {
    pub id: String,
    pub attempts: i32,
    pub event_id: String,
    pub event_type: String,
    pub event_version: i32,
    pub payload: String,
    pub headers: Option<&'a str>,
    pub occurred_at: DateTime<Utc>,
}

impl OutboxRow<'_> {
    pub fn leased(self) -> Result<LeasedMessage, BoxError> {
        let headers: OutboxHeaders = serde_json::from_str(self.headers.unwrap_or("{}"))?;
        Ok(LeasedMessage {
            id: self.id,
            attempts: self.attempts,
            message: OutgoingMessage {
                event_id: self.event_id,
                name: self.event_type,
                version: self.event_version as u32,
                occurred_at: self
                    .occurred_at
                    .to_rfc3339_opts(SecondsFormat::Millis, true),
                keyed: headers.keyed,
                routing_key: headers.routing_key,
                content_type: headers.content_type,
                body: self.payload,
            },
        })
    }
}

/// `occurred_at` of a message, as a time.
pub fn occurred_at(message: &OutgoingMessage) -> Result<DateTime<Utc>, BoxError> {
    Ok(DateTime::parse_from_rfc3339(&message.occurred_at)?.with_timezone(&Utc))
}

/// The broker message an event becomes; adapters write it with their `add`.
pub fn outgoing<T: Serialize>(
    bus: &Bus,
    event: &EventDefinition,
    data: &T,
    options: PublishOptions,
) -> Result<OutgoingMessage, BoxError> {
    Ok(bus.message(event, &bus.envelope(event, data, &options)?)?)
}

/// What the relay needs from an outbox table or collection.
#[async_trait]
pub trait OutboxStore: Send + Sync {
    /// Claims up to `batch` due rows, oldest first, hidden from other relays until `until`.
    async fn lease(
        &self,
        now: DateTime<Utc>,
        until: DateTime<Utc>,
        batch: i64,
    ) -> Result<Vec<LeasedMessage>, BoxError>;
    async fn dispatched(&self, id: &str, now: DateTime<Utc>) -> Result<(), BoxError>;
    /// Records a failed delivery: `next` is the next try, `None` when the row is dead.
    async fn failed(
        &self,
        id: &str,
        attempts: i32,
        error: &str,
        next: Option<DateTime<Utc>>,
    ) -> Result<(), BoxError>;
    /// Deletes up to `batch` rows dispatched before `before`; says how many.
    async fn purge(&self, before: DateTime<Utc>, batch: i64) -> Result<u64, BoxError>;
}

/// How the relay polls, retries and purges. The defaults are .NET's and Node's.
#[derive(Debug, Clone)]
pub struct RelayOptions {
    /// When a pass found less than a batch. 5 s.
    pub polling_interval: std::time::Duration,
    /// 100.
    pub batch_size: i64,
    /// Deliveries tried before a row is dead. 8.
    pub max_attempts: i32,
    /// How long a leased row stays hidden. 5 min.
    pub lease: Duration,
    /// How long dispatched rows are kept; zero keeps them. 7 days.
    pub retention: Duration,
    /// 1 hour.
    pub purge_interval: Duration,
    /// 500.
    pub purge_batch_size: i64,
}

impl Default for RelayOptions {
    fn default() -> Self {
        Self {
            polling_interval: std::time::Duration::from_secs(5),
            batch_size: 100,
            max_attempts: 8,
            lease: Duration::minutes(5),
            retention: Duration::days(7),
            purge_interval: Duration::hours(1),
            purge_batch_size: 500,
        }
    }
}

/// The wait after failed attempt `n`: 2^n seconds, at most 5 minutes.
pub fn backoff(attempt: i32) -> Duration {
    Duration::seconds(2i64.saturating_pow(attempt.clamp(0, 30) as u32).min(300))
}

/// Delivers the outbox to the broker.
pub struct OutboxRelay {
    pub store: Arc<dyn OutboxStore>,
    pub transport: Arc<dyn Transport>,
    pub options: RelayOptions,
}

impl OutboxRelay {
    /// One pass: lease a batch, deliver it, record each outcome. Says how many were dispatched.
    pub async fn drain_once(&self) -> Result<usize, BoxError> {
        let now = Utc::now();
        let leased = self
            .store
            .lease(now, now + self.options.lease, self.options.batch_size)
            .await?;
        let mut dispatched = 0;
        for LeasedMessage {
            id,
            attempts,
            message,
        } in leased
        {
            match self.transport.publish(message).await {
                Ok(()) => {
                    self.store.dispatched(&id, Utc::now()).await?;
                    dispatched += 1;
                }
                Err(error) => {
                    let attempt = attempts + 1;
                    let next = (attempt < self.options.max_attempts)
                        .then(|| Utc::now() + backoff(attempt));
                    let error: String = error.to_string().chars().take(2000).collect();
                    self.store.failed(&id, attempt, &error, next).await?;
                }
            }
        }
        Ok(dispatched)
    }

    /// Deletes one batch of dispatched rows past retention.
    pub async fn purge_once(&self) -> Result<u64, BoxError> {
        if self.options.retention.is_zero() {
            return Ok(0);
        }
        self.store
            .purge(
                Utc::now() - self.options.retention,
                self.options.purge_batch_size,
            )
            .await
    }

    /// Polls until `shutdown` resolves; a pass in flight finishes first.
    pub async fn run(&self, shutdown: impl Future<Output = ()>) {
        tokio::pin!(shutdown);
        let mut last_purge: Option<DateTime<Utc>> = None;
        loop {
            let full = match self.drain_once().await {
                Ok(n) => n as i64 >= self.options.batch_size,
                Err(error) => {
                    eprintln!("tars-data: outbox pass failed: {error}");
                    false
                }
            };
            if last_purge.is_none_or(|at| Utc::now() - at >= self.options.purge_interval) {
                last_purge = Some(Utc::now());
                if let Err(error) = self.purge_once().await {
                    eprintln!("tars-data: outbox purge failed: {error}");
                }
            }
            let wait = if full {
                std::time::Duration::ZERO
            } else {
                self.options.polling_interval
            };
            tokio::select! {
                _ = &mut shutdown => return,
                _ = tokio::time::sleep(wait) => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_caps_at_five_minutes() {
        assert_eq!(backoff(1).num_seconds(), 2);
        assert_eq!(backoff(8).num_seconds(), 256);
        assert_eq!(backoff(9).num_seconds(), 300);
    }
}
