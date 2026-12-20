//! The outbox and inbox of spec/sql on PostgreSQL. Transactions are explicit: write the outbox row or claim the inbox
//! row on the `&mut PgConnection` of the transaction that changes the state (`&mut *tx`), so both commit or neither.
//! [`OutboxRelay`] delivers the outbox to the broker; any number of relays can run, each leases different rows.

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool, Row};
use std::sync::Arc;
use tars_messaging::{Bus, EventDefinition, OutgoingMessage, PublishOptions, Transport};

const PENDING: i16 = 0;
const DISPATCHED: i16 = 1;
const DEAD: i16 = 2;

/// What the `headers` column holds: what the row needs to become a broker message again.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Headers {
    content_type: String,
    routing_key: String,
    keyed: bool,
}

/// A row the relay claimed.
#[derive(Debug, Clone)]
pub struct LeasedMessage {
    pub id: uuid::Uuid,
    pub attempts: i32,
    pub message: OutgoingMessage,
}

/// The outbox table (`spec/sql/outbox.postgres.sql`).
#[derive(Debug, Clone)]
pub struct PgOutbox {
    table: String,
}

impl Default for PgOutbox {
    fn default() -> Self {
        Self::new("tars_outbox_message")
    }
}

impl PgOutbox {
    /// The table, with its schema: `orders.tars_outbox_message`. Fixed by the application, never from input.
    pub fn new(table: impl Into<String>) -> Self {
        Self {
            table: table.into(),
        }
    }

    /// Writes `message` on `conn`: pass the transaction of the state change.
    pub async fn add(
        &self,
        conn: &mut PgConnection,
        message: &OutgoingMessage,
    ) -> sqlx::Result<()> {
        let occurred = DateTime::parse_from_rfc3339(&message.occurred_at)
            .map_err(|e| sqlx::Error::Encode(Box::new(e)))?
            .with_timezone(&Utc);
        let event_id = uuid::Uuid::parse_str(&message.event_id)
            .map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
        let headers = serde_json::to_string(&Headers {
            content_type: message.content_type.clone(),
            routing_key: message.routing_key.clone(),
            keyed: message.keyed,
        })
        .expect("headers serialize");
        let now = Utc::now();
        sqlx::query(&format!(
            "INSERT INTO {} (id, event_id, event_type, event_version, payload, headers, occurred_at, created_at, status, attempts, next_attempt_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, {PENDING}, 0, $8)",
            self.table
        ))
        .bind(uuid::Uuid::now_v7())
        .bind(event_id)
        .bind(&message.name)
        .bind(message.version as i32)
        .bind(&message.body)
        .bind(headers)
        .bind(occurred)
        .bind(now)
        .execute(conn)
        .await
        .map(drop)
    }

    /// Publishes through the outbox: the event is sent if and only if `conn`'s transaction commits.
    pub async fn publish<T: Serialize>(
        &self,
        conn: &mut PgConnection,
        bus: &Bus,
        event: &EventDefinition,
        data: &T,
        options: PublishOptions,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let message = bus.message(event, &bus.envelope(event, data, &options)?)?;
        Ok(self.add(conn, &message).await?)
    }

    /// Claims up to `batch` due rows, oldest first, hidden from other relays until `until`.
    pub async fn lease(
        &self,
        pool: &PgPool,
        now: DateTime<Utc>,
        until: DateTime<Utc>,
        batch: i64,
    ) -> sqlx::Result<Vec<LeasedMessage>> {
        let t = &self.table;
        let rows = sqlx::query(&format!(
            "UPDATE {t} SET next_attempt_at = $2 WHERE id IN (\
               SELECT id FROM {t} WHERE status = {PENDING} AND next_attempt_at <= $1 ORDER BY next_attempt_at, id LIMIT $3 FOR UPDATE SKIP LOCKED) \
             RETURNING id, attempts, event_id, event_type, event_version, payload, headers, occurred_at"
        ))
        .bind(now)
        .bind(until)
        .bind(batch)
        .fetch_all(pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                let headers: Headers = serde_json::from_str(
                    row.try_get::<Option<String>, _>("headers")?
                        .as_deref()
                        .unwrap_or("{}"),
                )
                .map_err(|e| sqlx::Error::Decode(Box::new(e)))?;
                Ok(LeasedMessage {
                    id: row.try_get("id")?,
                    attempts: row.try_get("attempts")?,
                    message: OutgoingMessage {
                        event_id: row.try_get::<uuid::Uuid, _>("event_id")?.to_string(),
                        name: row.try_get("event_type")?,
                        version: row.try_get::<i32, _>("event_version")? as u32,
                        occurred_at: row
                            .try_get::<DateTime<Utc>, _>("occurred_at")?
                            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                        keyed: headers.keyed,
                        routing_key: headers.routing_key,
                        content_type: headers.content_type,
                        body: row.try_get("payload")?,
                    },
                })
            })
            .collect()
    }

    pub async fn dispatched(
        &self,
        pool: &PgPool,
        id: uuid::Uuid,
        now: DateTime<Utc>,
    ) -> sqlx::Result<()> {
        sqlx::query(&format!("UPDATE {} SET status = {DISPATCHED}, processed_at = $1, next_attempt_at = NULL, error = NULL WHERE id = $2", self.table))
            .bind(now)
            .bind(id)
            .execute(pool)
            .await
            .map(drop)
    }

    /// Records a failed delivery: `next` is the next try, `None` when the row is dead.
    pub async fn failed(
        &self,
        pool: &PgPool,
        id: uuid::Uuid,
        attempts: i32,
        error: &str,
        next: Option<DateTime<Utc>>,
    ) -> sqlx::Result<()> {
        let error: String = error.chars().take(2000).collect();
        sqlx::query(&format!("UPDATE {} SET status = $1, attempts = $2, error = $3, next_attempt_at = $4 WHERE id = $5", self.table))
            .bind(if next.is_some() { PENDING } else { DEAD })
            .bind(attempts)
            .bind(error)
            .bind(next)
            .bind(id)
            .execute(pool)
            .await
            .map(drop)
    }

    /// Deletes up to `batch` rows dispatched before `before`; says how many.
    pub async fn purge(
        &self,
        pool: &PgPool,
        before: DateTime<Utc>,
        batch: i64,
    ) -> sqlx::Result<u64> {
        let t = &self.table;
        let done = sqlx::query(&format!(
            "DELETE FROM {t} WHERE id IN (SELECT id FROM {t} WHERE status = {DISPATCHED} AND processed_at < $1 ORDER BY processed_at LIMIT $2)"
        ))
        .bind(before)
        .bind(batch)
        .execute(pool)
        .await?;
        Ok(done.rows_affected())
    }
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
    pub pool: PgPool,
    pub outbox: PgOutbox,
    pub transport: Arc<dyn Transport>,
    pub options: RelayOptions,
}

impl OutboxRelay {
    /// One pass: lease a batch, deliver it, record each outcome. Says how many were dispatched.
    pub async fn drain_once(&self) -> sqlx::Result<usize> {
        let now = Utc::now();
        let leased = self
            .outbox
            .lease(
                &self.pool,
                now,
                now + self.options.lease,
                self.options.batch_size,
            )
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
                    self.outbox.dispatched(&self.pool, id, Utc::now()).await?;
                    dispatched += 1;
                }
                Err(error) => {
                    let attempt = attempts + 1;
                    let next = (attempt < self.options.max_attempts)
                        .then(|| Utc::now() + backoff(attempt));
                    self.outbox
                        .failed(&self.pool, id, attempt, &error.to_string(), next)
                        .await?;
                }
            }
        }
        Ok(dispatched)
    }

    /// Deletes one batch of dispatched rows past retention.
    pub async fn purge_once(&self) -> sqlx::Result<u64> {
        if self.options.retention.is_zero() {
            return Ok(0);
        }
        self.outbox
            .purge(
                &self.pool,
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

/// The inbox table (`spec/sql/inbox.postgres.sql`).
#[derive(Debug, Clone)]
pub struct PgInbox {
    table: String,
}

impl Default for PgInbox {
    fn default() -> Self {
        Self::new("tars_inbox_message")
    }
}

impl PgInbox {
    pub fn new(table: impl Into<String>) -> Self {
        Self {
            table: table.into(),
        }
    }

    /// On the handler's transaction: records that `consumer` processes the event, or says `false` when it already
    /// did (skip the handler). A concurrent delivery waits on the row and then sees it.
    pub async fn claim(
        &self,
        conn: &mut PgConnection,
        consumer: &str,
        event_id: &str,
        event_type: &str,
    ) -> sqlx::Result<bool> {
        let event_id =
            uuid::Uuid::parse_str(event_id).map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
        let done = sqlx::query(&format!(
            "INSERT INTO {} (consumer, event_id, event_type, processed_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            self.table
        ))
        .bind(consumer)
        .bind(event_id)
        .bind(event_type)
        .bind(Utc::now())
        .execute(conn)
        .await?;
        Ok(done.rows_affected() == 1)
    }
}
