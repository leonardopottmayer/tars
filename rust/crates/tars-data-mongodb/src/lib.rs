//! The outbox and inbox on MongoDB, with transactions (a replica set or a sharded cluster). Write the outbox document
//! or claim the inbox document on the `&mut ClientSession` of the transaction that changes the state. Field names are
//! the spec/sql column names; run [`create_outbox_indexes`] once.

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use futures::TryStreamExt;
use mongodb::bson::{self, Document, doc};
use mongodb::options::IndexOptions;
use mongodb::{ClientSession, Collection, Database, IndexModel};
use serde::{Deserialize, Serialize};
use tars_data::{
    BoxError, DEAD, DISPATCHED, LeasedMessage, OutboxHeaders, OutboxRow, OutboxStore, PENDING,
};
use tars_messaging::{Bus, EventDefinition, OutgoingMessage, PublishOptions};

fn date(t: DateTime<Utc>) -> bson::DateTime {
    bson::DateTime::from_millis(t.timestamp_millis())
}

#[derive(Debug, Serialize, Deserialize)]
struct OutboxDocument {
    _id: String,
    event_id: String,
    event_type: String,
    event_version: i32,
    payload: String,
    headers: OutboxHeaders,
    occurred_at: bson::DateTime,
    created_at: bson::DateTime,
    status: i32,
    attempts: i32,
    next_attempt_at: Option<bson::DateTime>,
    processed_at: Option<bson::DateTime>,
    error: Option<String>,
}

/// The outbox collection, `tars_outbox_message` by default.
#[derive(Debug, Clone)]
pub struct MongoOutbox {
    messages: Collection<OutboxDocument>,
}

impl MongoOutbox {
    pub fn new(db: &Database) -> Self {
        Self::with_collection(db, "tars_outbox_message")
    }

    pub fn with_collection(db: &Database, collection: &str) -> Self {
        Self {
            messages: db.collection(collection),
        }
    }

    /// Writes `message` on `session`: pass the session of the transaction that changes the state.
    pub async fn add(
        &self,
        session: &mut ClientSession,
        message: &OutgoingMessage,
    ) -> Result<(), BoxError> {
        let now = date(Utc::now());
        let document = OutboxDocument {
            _id: uuid::Uuid::now_v7().to_string(),
            event_id: message.event_id.clone(),
            event_type: message.name.clone(),
            event_version: message.version as i32,
            payload: message.body.clone(),
            headers: OutboxHeaders::of(message),
            occurred_at: date(tars_data::occurred_at(message)?),
            created_at: now,
            status: PENDING.into(),
            attempts: 0,
            next_attempt_at: Some(now),
            processed_at: None,
            error: None,
        };
        self.messages.insert_one(document).session(session).await?;
        Ok(())
    }

    /// Publishes through the outbox: the event is sent if and only if the session's transaction commits.
    pub async fn publish<T: Serialize>(
        &self,
        session: &mut ClientSession,
        bus: &Bus,
        event: &EventDefinition,
        data: &T,
        options: PublishOptions,
    ) -> Result<(), BoxError> {
        self.add(session, &tars_data::outgoing(bus, event, data, options)?)
            .await
    }
}

#[async_trait]
impl OutboxStore for MongoOutbox {
    // ponytail: one findOneAndUpdate per row (atomic, so relays never share one); a batch is that many round trips.
    async fn lease(
        &self,
        now: DateTime<Utc>,
        until: DateTime<Utc>,
        batch: i64,
    ) -> Result<Vec<LeasedMessage>, BoxError> {
        let mut leased = Vec::new();
        while (leased.len() as i64) < batch {
            let Some(d) = self
                .messages
                .find_one_and_update(
                    doc! { "status": i32::from(PENDING), "next_attempt_at": { "$lte": date(now) } },
                    doc! { "$set": { "next_attempt_at": date(until) } },
                )
                .sort(doc! { "next_attempt_at": 1, "_id": 1 })
                .await?
            else {
                break;
            };
            let headers = d.headers.to_json();
            leased.push(
                OutboxRow {
                    id: d._id,
                    attempts: d.attempts,
                    event_id: d.event_id,
                    event_type: d.event_type,
                    event_version: d.event_version,
                    payload: d.payload,
                    headers: Some(&headers),
                    occurred_at: DateTime::from_timestamp_millis(d.occurred_at.timestamp_millis())
                        .unwrap_or_default(),
                }
                .leased()?,
            );
        }
        Ok(leased)
    }

    async fn dispatched(&self, id: &str, now: DateTime<Utc>) -> Result<(), BoxError> {
        let set = doc! { "status": i32::from(DISPATCHED), "processed_at": date(now), "next_attempt_at": null, "error": null };
        self.messages
            .update_one(doc! { "_id": id }, doc! { "$set": set })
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
        let status = i32::from(if next.is_some() { PENDING } else { DEAD });
        let set = doc! { "status": status, "attempts": attempts, "error": error, "next_attempt_at": next.map(date) };
        self.messages
            .update_one(doc! { "_id": id }, doc! { "$set": set })
            .await?;
        Ok(())
    }

    async fn purge(&self, before: DateTime<Utc>, batch: i64) -> Result<u64, BoxError> {
        let ids: Vec<String> = self
            .messages
            .clone_with_type::<Document>()
            .find(doc! { "status": i32::from(DISPATCHED), "processed_at": { "$lt": date(before) } })
            .projection(doc! { "_id": 1 })
            .limit(batch)
            .await?
            .try_collect::<Vec<Document>>()
            .await?
            .into_iter()
            .filter_map(|d| d.get_str("_id").ok().map(Into::into))
            .collect();
        if ids.is_empty() {
            return Ok(0);
        }
        Ok(self
            .messages
            .delete_many(doc! { "_id": { "$in": ids } })
            .await?
            .deleted_count)
    }
}

/// The indexes of the outbox: one event once, and the relay's search for due messages.
pub async fn create_outbox_indexes(db: &Database, collection: &str) -> Result<(), BoxError> {
    let unique = IndexModel::builder()
        .keys(doc! { "event_id": 1 })
        .options(
            IndexOptions::builder()
                .name("ux_tars_outbox_message_event_id".to_owned())
                .unique(true)
                .build(),
        )
        .build();
    let due = IndexModel::builder()
        .keys(doc! { "next_attempt_at": 1, "_id": 1 })
        .options(
            IndexOptions::builder()
                .name("ix_tars_outbox_message_due".to_owned())
                .partial_filter_expression(doc! { "status": i32::from(PENDING) })
                .build(),
        )
        .build();
    db.collection::<Document>(collection)
        .create_indexes([unique, due])
        .await?;
    Ok(())
}

/// The inbox collection, `tars_inbox_message` by default, keyed by consumer and event. Tars never deletes its
/// documents: a TTL index on `processed_at` can.
#[derive(Debug, Clone)]
pub struct MongoInbox {
    processed: Collection<Document>,
}

impl MongoInbox {
    pub fn new(db: &Database) -> Self {
        Self::with_collection(db, "tars_inbox_message")
    }

    pub fn with_collection(db: &Database, collection: &str) -> Self {
        Self {
            processed: db.collection(collection),
        }
    }

    /// On the handler's transaction: records that `consumer` processes the event, or says `false` when it already
    /// did (skip the handler). A concurrent delivery fails its transaction with a write conflict, and is skipped on
    /// retry.
    pub async fn claim(
        &self,
        session: &mut ClientSession,
        consumer: &str,
        event_id: &str,
        event_type: &str,
    ) -> Result<bool, BoxError> {
        let id = doc! { "consumer": consumer, "event_id": event_id };
        if self
            .processed
            .find_one(doc! { "_id": id.clone() })
            .session(&mut *session)
            .await?
            .is_some()
        {
            return Ok(false);
        }
        let document =
            doc! { "_id": id, "event_type": event_type, "processed_at": date(Utc::now()) };
        self.processed.insert_one(document).session(session).await?;
        Ok(true)
    }
}
