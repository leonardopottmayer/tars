//! The outbox and inbox of spec/sql on SQLite. Write the outbox row or claim the inbox row on the `&mut
//! SqliteConnection` of the transaction that changes the state. SQLite has one writer at a time, so the relay's lease
//! is a single `UPDATE ... RETURNING` and needs no lock clause. Times are RFC 3339 text in UTC with milliseconds,
//! which sorts as time does.

use async_trait::async_trait;
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use sqlx::{Row, SqliteConnection, SqlitePool};
use tars_data::{
    BoxError, DEAD, DISPATCHED, LeasedMessage, OutboxHeaders, OutboxRow, OutboxStore, PENDING,
};
use tars_messaging::{Bus, EventDefinition, OutgoingMessage, PublishOptions};

fn time(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// The outbox table (`spec/sql/outbox.sqlite.sql`).
#[derive(Debug, Clone)]
pub struct SqliteOutbox {
    pool: SqlitePool,
    table: String,
}

impl SqliteOutbox {
    /// The table `tars_outbox_message`; the pool is what the relay leases with.
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            pool,
            table: "tars_outbox_message".into(),
        }
    }

    /// Fixed by the application, never from input.
    pub fn table(mut self, table: impl Into<String>) -> Self {
        self.table = table.into();
        self
    }

    /// Writes `message` on `conn`: pass the transaction of the state change.
    pub async fn add(
        &self,
        conn: &mut SqliteConnection,
        message: &OutgoingMessage,
    ) -> Result<(), BoxError> {
        let now = time(Utc::now());
        sqlx::query(&format!(
            "INSERT INTO {} (id, event_id, event_type, event_version, payload, headers, occurred_at, created_at, status, attempts, next_attempt_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, {PENDING}, 0, ?8)",
            self.table
        ))
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(&message.event_id)
        .bind(&message.name)
        .bind(message.version as i32)
        .bind(&message.body)
        .bind(OutboxHeaders::of(message).to_json())
        .bind(time(tars_data::occurred_at(message)?))
        .bind(now)
        .execute(conn)
        .await?;
        Ok(())
    }

    /// Publishes through the outbox: the event is sent if and only if `conn`'s transaction commits.
    pub async fn publish<T: Serialize>(
        &self,
        conn: &mut SqliteConnection,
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
impl OutboxStore for SqliteOutbox {
    async fn lease(
        &self,
        now: DateTime<Utc>,
        until: DateTime<Utc>,
        batch: i64,
    ) -> Result<Vec<LeasedMessage>, BoxError> {
        let t = &self.table;
        let rows = sqlx::query(&format!(
            "UPDATE {t} SET next_attempt_at = ?2 WHERE id IN (\
               SELECT id FROM {t} WHERE status = {PENDING} AND next_attempt_at <= ?1 ORDER BY next_attempt_at, id LIMIT ?3) \
             RETURNING id, attempts, event_id, event_type, event_version, payload, headers, occurred_at"
        ))
        .bind(time(now))
        .bind(time(until))
        .bind(batch)
        .fetch_all(&self.pool)
        .await?;
        let mut leased: Vec<LeasedMessage> = rows
            .iter()
            .map(|row| {
                let occurred: String = row.try_get("occurred_at")?;
                OutboxRow {
                    id: row.try_get("id")?,
                    attempts: row.try_get("attempts")?,
                    event_id: row.try_get("event_id")?,
                    event_type: row.try_get("event_type")?,
                    event_version: row.try_get("event_version")?,
                    payload: row.try_get("payload")?,
                    headers: row.try_get("headers")?,
                    occurred_at: DateTime::parse_from_rfc3339(&occurred)?.with_timezone(&Utc),
                }
                .leased()
            })
            .collect::<Result<_, BoxError>>()?;
        // RETURNING has no order: keep the oldest first.
        leased.sort_by(|a, b| {
            a.message
                .occurred_at
                .cmp(&b.message.occurred_at)
                .then(a.id.cmp(&b.id))
        });
        Ok(leased)
    }

    async fn dispatched(&self, id: &str, now: DateTime<Utc>) -> Result<(), BoxError> {
        sqlx::query(&format!(
            "UPDATE {} SET status = {DISPATCHED}, processed_at = ?1, next_attempt_at = NULL, error = NULL WHERE id = ?2",
            self.table
        ))
        .bind(time(now))
        .bind(id)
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
            "UPDATE {} SET status = ?1, attempts = ?2, error = ?3, next_attempt_at = ?4 WHERE id = ?5",
            self.table
        ))
        .bind(if next.is_some() { PENDING } else { DEAD })
        .bind(attempts)
        .bind(error)
        .bind(next.map(time))
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn purge(&self, before: DateTime<Utc>, batch: i64) -> Result<u64, BoxError> {
        let t = &self.table;
        let done = sqlx::query(&format!(
            "DELETE FROM {t} WHERE id IN (SELECT id FROM {t} WHERE status = {DISPATCHED} AND processed_at < ?1 ORDER BY processed_at LIMIT ?2)"
        ))
        .bind(time(before))
        .bind(batch)
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected())
    }
}

/// The inbox table (`spec/sql/inbox.sqlite.sql`).
#[derive(Debug, Clone)]
pub struct SqliteInbox {
    table: String,
}

impl Default for SqliteInbox {
    fn default() -> Self {
        Self::new("tars_inbox_message")
    }
}

impl SqliteInbox {
    pub fn new(table: impl Into<String>) -> Self {
        Self {
            table: table.into(),
        }
    }

    /// On the handler's transaction: records that `consumer` processes the event, or says `false` when it already
    /// did (skip the handler).
    pub async fn claim(
        &self,
        conn: &mut SqliteConnection,
        consumer: &str,
        event_id: &str,
        event_type: &str,
    ) -> Result<bool, BoxError> {
        let done = sqlx::query(&format!(
            "INSERT INTO {} (consumer, event_id, event_type, processed_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO NOTHING",
            self.table
        ))
        .bind(consumer)
        .bind(event_id)
        .bind(event_type)
        .bind(time(Utc::now()))
        .execute(conn)
        .await?;
        Ok(done.rows_affected() == 1)
    }
}
