//! The outbox and inbox of spec/sql on PostgreSQL. Transactions are explicit: write the outbox row or claim the inbox
//! row on the `&mut PgConnection` of the transaction that changes the state (`&mut *tx`), so both commit or neither.
//! [`PgOutbox`] is also the relay's [`OutboxStore`].

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{PgConnection, PgPool, Row};
use tars_data::{
    BoxError, DEAD, DISPATCHED, LeasedMessage, OutboxHeaders, OutboxRow, OutboxStore, PENDING,
};
use tars_messaging::{Bus, EventDefinition, OutgoingMessage, PublishOptions};

fn uuid(id: &str) -> Result<uuid::Uuid, BoxError> {
    Ok(uuid::Uuid::parse_str(id)?)
}

/// The outbox table (`spec/sql/outbox.postgres.sql`).
#[derive(Debug, Clone)]
pub struct PgOutbox {
    pool: PgPool,
    table: String,
}

impl PgOutbox {
    /// The table `tars_outbox_message`; the pool is what the relay leases with.
    pub fn new(pool: PgPool) -> Self {
        Self {
            pool,
            table: "tars_outbox_message".into(),
        }
    }

    /// The table, with its schema: `orders.tars_outbox_message`. Fixed by the application, never from input.
    pub fn table(mut self, table: impl Into<String>) -> Self {
        self.table = table.into();
        self
    }

    /// Writes `message` on `conn`: pass the transaction of the state change.
    pub async fn add(
        &self,
        conn: &mut PgConnection,
        message: &OutgoingMessage,
    ) -> Result<(), BoxError> {
        let now = Utc::now();
        sqlx::query(&format!(
            "INSERT INTO {} (id, event_id, event_type, event_version, payload, headers, occurred_at, created_at, status, attempts, next_attempt_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, {PENDING}, 0, $8)",
            self.table
        ))
        .bind(uuid::Uuid::now_v7())
        .bind(uuid(&message.event_id)?)
        .bind(&message.name)
        .bind(message.version as i32)
        .bind(&message.body)
        .bind(OutboxHeaders::of(message).to_json())
        .bind(tars_data::occurred_at(message)?)
        .bind(now)
        .execute(conn)
        .await?;
        Ok(())
    }

    /// Publishes through the outbox: the event is sent if and only if `conn`'s transaction commits.
    pub async fn publish<T: Serialize>(
        &self,
        conn: &mut PgConnection,
        bus: &Bus,
        event: &EventDefinition,
        data: &T,
        options: PublishOptions,
    ) -> Result<(), BoxError> {
        self.add(conn, &tars_data::outgoing(bus, event, data, options)?)
            .await
    }
}

#[async_trait]
impl OutboxStore for PgOutbox {
    async fn lease(
        &self,
        now: DateTime<Utc>,
        until: DateTime<Utc>,
        batch: i64,
    ) -> Result<Vec<LeasedMessage>, BoxError> {
        let t = &self.table;
        let rows = sqlx::query(&format!(
            "UPDATE {t} SET next_attempt_at = $2 WHERE id IN (\
               SELECT id FROM {t} WHERE status = {PENDING} AND next_attempt_at <= $1 ORDER BY next_attempt_at, id LIMIT $3 FOR UPDATE SKIP LOCKED) \
             RETURNING id, attempts, event_id, event_type, event_version, payload, headers, occurred_at"
        ))
        .bind(now)
        .bind(until)
        .bind(batch)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|row| {
                OutboxRow {
                    id: row.try_get::<uuid::Uuid, _>("id")?.to_string(),
                    attempts: row.try_get("attempts")?,
                    event_id: row.try_get::<uuid::Uuid, _>("event_id")?.to_string(),
                    event_type: row.try_get("event_type")?,
                    event_version: row.try_get("event_version")?,
                    payload: row.try_get("payload")?,
                    headers: row.try_get("headers")?,
                    occurred_at: row.try_get("occurred_at")?,
                }
                .leased()
            })
            .collect()
    }

    async fn dispatched(&self, id: &str, now: DateTime<Utc>) -> Result<(), BoxError> {
        sqlx::query(&format!(
            "UPDATE {} SET status = {DISPATCHED}, processed_at = $1, next_attempt_at = NULL, error = NULL WHERE id = $2",
            self.table
        ))
        .bind(now)
        .bind(uuid(id)?)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn failed(
        &self,
        id: &str,
        attempts: i32,
        error: &str,
        next: Option<DateTime<Utc>>,
    ) -> Result<(), BoxError> {
        sqlx::query(&format!(
            "UPDATE {} SET status = $1, attempts = $2, error = $3, next_attempt_at = $4 WHERE id = $5",
            self.table
        ))
        .bind(if next.is_some() { PENDING } else { DEAD })
        .bind(attempts)
        .bind(error)
        .bind(next)
        .bind(uuid(id)?)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn purge(&self, before: DateTime<Utc>, batch: i64) -> Result<u64, BoxError> {
        let t = &self.table;
        let done = sqlx::query(&format!(
            "DELETE FROM {t} WHERE id IN (SELECT id FROM {t} WHERE status = {DISPATCHED} AND processed_at < $1 ORDER BY processed_at LIMIT $2)"
        ))
        .bind(before)
        .bind(batch)
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected())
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
    ) -> Result<bool, BoxError> {
        let done = sqlx::query(&format!(
            "INSERT INTO {} (consumer, event_id, event_type, processed_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            self.table
        ))
        .bind(consumer)
        .bind(uuid(event_id)?)
        .bind(event_type)
        .bind(Utc::now())
        .execute(conn)
        .await?;
        Ok(done.rows_affected() == 1)
    }
}
