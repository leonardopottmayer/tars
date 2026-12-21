//! Against an in-memory SQLite with the spec/sql tables.

use async_trait::async_trait;
use sqlx::sqlite::SqlitePoolOptions;
use std::sync::{Arc, Mutex};
use tars_data::{OutboxRelay, RelayOptions};
use tars_data_sqlite::{SqliteInbox, SqliteOutbox};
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

#[tokio::test]
async fn outbox_relay_and_inbox() {
    // One connection: an in-memory database lives as long as its connection.
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    for file in ["outbox", "inbox"] {
        let ddl = std::fs::read_to_string(format!(
            "{}/../../../spec/sql/{file}.sqlite.sql",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        sqlx::raw_sql(&ddl.replace("{schema}", "main"))
            .execute(&pool)
            .await
            .unwrap();
    }
    let outbox = SqliteOutbox::new(pool.clone());
    let bus = Bus::new(
        Arc::new(MemoryTransport::default()),
        BusOptions::new("tars/tests"),
    );
    let placed = EventDefinition::new("orders.order-placed").unwrap();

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
        store: Arc::new(outbox),
        transport: transport.clone(),
        options: RelayOptions::default(),
    };
    assert_eq!(
        relay.drain_once().await.unwrap(),
        0,
        "the first delivery fails"
    );
    let row: (i64, i64) = sqlx::query_as("select status, attempts from tars_outbox_message")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, (0, 1));
    sqlx::query("update tars_outbox_message set next_attempt_at = '2000-01-01T00:00:00.000Z'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(relay.drain_once().await.unwrap(), 1);
    let sent = transport.inner.published();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].body.contains("\"id\":2"));
    assert_eq!(
        relay.drain_once().await.unwrap(),
        0,
        "dispatched rows are not sent again"
    );

    let inbox = SqliteInbox::default();
    let mut tx = pool.begin().await.unwrap();
    assert!(
        inbox
            .claim(&mut tx, "billing.charge", &sent[0].event_id, &sent[0].name)
            .await
            .unwrap()
    );
    assert!(
        !inbox
            .claim(&mut tx, "billing.charge", &sent[0].event_id, &sent[0].name)
            .await
            .unwrap()
    );
    assert!(
        inbox
            .claim(&mut tx, "audit.log", &sent[0].event_id, &sent[0].name)
            .await
            .unwrap()
    );
    tx.commit().await.unwrap();
}
