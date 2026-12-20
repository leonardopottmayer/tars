//! Against a real PostgreSQL with the spec/sql tables: skipped without POSTGRES_URL.

use async_trait::async_trait;
use sqlx::PgPool;
use std::sync::{Arc, Mutex};
use tars_data::*;
use tars_messaging::{
    Binding, Bus, BusOptions, Deliver, EventDefinition, MemoryTransport, OutgoingMessage,
    PublishOptions, Result, Transport,
};

/// Fails the first publish, then forwards.
#[derive(Default)]
struct Flaky {
    inner: MemoryTransport,
    failed: Mutex<bool>,
}

#[async_trait]
impl Transport for Flaky {
    fn keyed_routing(&self) -> bool {
        true
    }
    async fn publish(&self, message: OutgoingMessage) -> Result<()> {
        if !std::mem::replace(&mut *self.failed.lock().unwrap(), true) {
            return Err(tars_messaging::MessagingError::Transport("down".into()));
        }
        self.inner.publish(message).await
    }
    async fn start(&self, b: Vec<Binding>, d: Deliver) -> Result<()> {
        self.inner.start(b, d).await
    }
    async fn close(&self) -> Result<()> {
        Ok(())
    }
}

async fn schema(pool: &PgPool) -> String {
    let schema = format!("tars_test_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("create schema {schema}"))
        .execute(pool)
        .await
        .unwrap();
    for file in ["outbox", "inbox"] {
        let ddl = std::fs::read_to_string(format!(
            "{}/../../../spec/sql/{file}.postgres.sql",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        sqlx::raw_sql(&ddl.replace("{schema}", &schema))
            .execute(pool)
            .await
            .unwrap();
    }
    schema
}

#[tokio::test]
async fn outbox_relay_and_inbox() {
    let Ok(url) = std::env::var("POSTGRES_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    let schema = schema(&pool).await;
    let outbox = PgOutbox::new(format!("{schema}.tars_outbox_message"));
    let bus = Bus::new(
        Arc::new(MemoryTransport::default()),
        BusOptions::new("tars/tests"),
    );
    let placed = EventDefinition::new("orders.order-placed").unwrap();

    // Rolled back: nothing to send. Committed: one row.
    let mut tx = pool.begin().await.unwrap();
    outbox
        .publish(
            &mut tx,
            &bus,
            &placed,
            &serde_json::json!({ "id": 1 }),
            PublishOptions::default(),
        )
        .await
        .unwrap();
    tx.rollback().await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    outbox
        .publish(
            &mut tx,
            &bus,
            &placed,
            &serde_json::json!({ "id": 2 }),
            PublishOptions::default(),
        )
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let transport = Arc::new(Flaky::default());
    let relay = OutboxRelay {
        pool: pool.clone(),
        outbox: outbox.clone(),
        transport: transport.clone(),
        options: RelayOptions::default(),
    };
    assert_eq!(
        relay.drain_once().await.unwrap(),
        0,
        "the first delivery fails"
    );
    let row = sqlx::query_as::<_, (i16, i32)>(&format!(
        "select status, attempts from {schema}.tars_outbox_message"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(row, (0, 1));
    sqlx::query(&format!(
        "update {schema}.tars_outbox_message set next_attempt_at = now()"
    ))
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(relay.drain_once().await.unwrap(), 1);
    let sent = transport.inner.published();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].body.contains("\"id\":2"));
    assert_eq!(sent[0].content_type, "application/vnd.tars.event+json");
    assert_eq!(
        relay.drain_once().await.unwrap(),
        0,
        "dispatched rows are not sent again"
    );

    let inbox = PgInbox::new(format!("{schema}.tars_inbox_message"));
    let mut tx = pool.begin().await.unwrap();
    assert!(
        inbox
            .claim(&mut tx, "billing.charge", &sent[0].event_id, &sent[0].name)
            .await
            .unwrap()
    );
    tx.commit().await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    assert!(
        !inbox
            .claim(&mut tx, "billing.charge", &sent[0].event_id, &sent[0].name)
            .await
            .unwrap(),
        "a redelivery is skipped"
    );
    assert!(
        inbox
            .claim(&mut tx, "audit.log", &sent[0].event_id, &sent[0].name)
            .await
            .unwrap(),
        "per consumer"
    );
    tx.rollback().await.unwrap();

    sqlx::query(&format!("drop schema {schema} cascade"))
        .execute(&pool)
        .await
        .unwrap();
}

#[test]
fn backoff_caps_at_five_minutes() {
    assert_eq!(backoff(1).num_seconds(), 2);
    assert_eq!(backoff(8).num_seconds(), 256);
    assert_eq!(backoff(9).num_seconds(), 300);
}
