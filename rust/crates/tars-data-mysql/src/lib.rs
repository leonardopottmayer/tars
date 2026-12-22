//! The outbox and inbox of spec/sql on MySQL 8 and MariaDB 10.6 or later. Write the outbox row or claim the inbox row
//! on the `&mut MySqlConnection` of the transaction that changes the state. MySQL has no `RETURNING`: the relay leases
//! in its own transaction, selecting the due ids `FOR UPDATE SKIP LOCKED`, so two relays never claim the same row.

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{MySqlConnection, MySqlPool, Row};
use tars_data::{
    BoxError, DEAD, DISPATCHED, LeasedMessage, OutboxHeaders, OutboxRow, OutboxStore, PENDING,
};
use tars_messaging::{Bus, EventDefinition, OutgoingMessage, PublishOptions};

/// The outbox table (`spec/sql/outbox.mysql.sql`).
#[derive(Debug, Clone)]
pub struct MySqlOutbox {
    pool: MySqlPool,
    table: String,
}

impl MySqlOutbox {
    /// The table `tars_outbox_message`; the pool is what the relay leases with.
    pub fn new(pool: MySqlPool) -> Self {
        Self {
            pool,
            table: "tars_outbox_message".into(),
        }
    }

    /// The table, with its database: `orders.tars_outbox_message`. Fixed by the application, never from input.
    pub fn table(mut self, table: impl Into<String>) -> Self {
        self.table = table.into();
        self
    }

    /// Writes `message` on `conn`: pass the transaction of the state change.
    pub async fn add(
        &self,
        conn: &mut MySqlConnection,
        message: &OutgoingMessage,
    ) -> Result<(), BoxError> {
        let now = Utc::now();
        sqlx::query(&format!(
            "INSERT INTO {} (id, event_id, event_type, event_version, payload, headers, occurred_at, created_at, status, attempts, next_attempt_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, {PENDING}, 0, ?)",
            self.table
        ))
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(&message.event_id)
        .bind(&message.name)
        .bind(message.version as i32)
        .bind(&message.body)
        .bind(OutboxHeaders::of(message).to_json())
        .bind(tars_data::occurred_at(message)?)
        .bind(now)
        .bind(now)
        .execute(conn)
        .await?;
        Ok(())
    }

    /// Publishes through the outbox: the event is sent if and only if `conn`'s transaction commits.
    pub async fn publish<T: Serialize>(
        &self,
        conn: &mut MySqlConnection,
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
impl OutboxStore for MySqlOutbox {
    async fn lease(
        &self,
        now: DateTime<Utc>,
        until: DateTime<Utc>,
        batch: i64,
    ) -> Result<Vec<LeasedMessage>, BoxError> {
        let t = &self.table;
        let mut tx = self.pool.begin().await?;
        let ids: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT id FROM {t} WHERE status = {PENDING} AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT ? FOR UPDATE SKIP LOCKED"
        ))
        .bind(now)
        .bind(batch)
        .fetch_all(&mut *tx)
        .await?;
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let list = vec!["?"; ids.len()].join(", ");
        let update_sql = format!("UPDATE {t} SET next_attempt_at = ? WHERE id IN ({list})");
        let mut update = sqlx::query(&update_sql).bind(until);
        for id in &ids {
            update = update.bind(id);
        }
        update.execute(&mut *tx).await?;
        let select_sql = format!(
            "SELECT id, attempts, event_id, event_type, event_version, payload, headers, occurred_at FROM {t} \
             WHERE id IN ({list}) ORDER BY occurred_at, id"
        );
        let mut select = sqlx::query(&select_sql);
        for id in &ids {
            select = select.bind(id);
        }
        let rows = select.fetch_all(&mut *tx).await?;
        tx.commit().await?;
        rows.iter()
            .map(|row| {
                OutboxRow {
                    id: row.try_get("id")?,
                    attempts: row.try_get("attempts")?,
                    event_id: row.try_get("event_id")?,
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
            "UPDATE {} SET status = {DISPATCHED}, processed_at = ?, next_attempt_at = NULL, error = NULL WHERE id = ?",
            self.table
        ))
        .bind(now)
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
            "UPDATE {} SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?",
            self.table
        ))
        .bind(if next.is_some() { PENDING } else { DEAD })
        .bind(attempts)
        .bind(error)
        .bind(next)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn purge(&self, before: DateTime<Utc>, batch: i64) -> Result<u64, BoxError> {
        // MySQL deletes with ORDER BY and LIMIT directly (it refuses LIMIT in an IN subquery).
        let done = sqlx::query(&format!(
            "DELETE FROM {} WHERE status = {DISPATCHED} AND processed_at < ? ORDER BY processed_at LIMIT ?",
            self.table
        ))
        .bind(before)
        .bind(batch)
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected())
    }
}

/// The inbox table (`spec/sql/inbox.mysql.sql`).
#[derive(Debug, Clone)]
pub struct MySqlInbox {
    table: String,
}

impl Default for MySqlInbox {
    fn default() -> Self {
        Self::new("tars_inbox_message")
    }
}

impl MySqlInbox {
    pub fn new(table: impl Into<String>) -> Self {
        Self {
            table: table.into(),
        }
    }

    /// On the handler's transaction: records that `consumer` processes the event, or says `false` when it already
    /// did (skip the handler). A concurrent delivery waits on the row and then sees it.
    pub async fn claim(
        &self,
        conn: &mut MySqlConnection,
        consumer: &str,
        event_id: &str,
        event_type: &str,
    ) -> Result<bool, BoxError> {
        // A duplicate key fails only this statement in MySQL, not the transaction.
        let inserted = sqlx::query(&format!(
            "INSERT INTO {} (consumer, event_id, event_type, processed_at) VALUES (?, ?, ?, ?)",
            self.table
        ))
        .bind(consumer)
        .bind(event_id)
        .bind(event_type)
        .bind(Utc::now())
        .execute(conn)
        .await;
        match inserted {
            Ok(_) => Ok(true),
            Err(sqlx::Error::Database(e)) if e.is_unique_violation() => Ok(false),
            Err(e) => Err(e.into()),
        }
    }
}
