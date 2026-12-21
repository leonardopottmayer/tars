//! Against a real MySQL with the spec/sql tables: skipped without MYSQL_URL.

use async_trait::async_trait;
use sqlx::MySqlPool;
use std::sync::{Arc, Mutex};
use tars_data::{OutboxRelay, RelayOptions};
use tars_data_mysql::{MySqlInbox, MySqlOutbox};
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
    let Ok(url) = std::env::var("MYSQL_URL") else {
        return;
    };
    let pool = MySqlPool::connect(&url).await.unwrap();
    let db = format!("tars_test_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!("create database {db}"))
        .execute(&pool)
        .await
        .unwrap();
    for file in ["outbox", "inbox"] {
        let ddl = std::fs::read_to_string(format!(
            "{}/../../../spec/sql/{file}.mysql.sql",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        sqlx::raw_sql(&ddl.replace("{schema}", &db))
            .execute(&pool)
            .await
            .unwrap();
    }
    let (outbox_table, inbox_table) = (
        format!("{db}.tars_outbox_message"),
        format!("{db}.tars_inbox_message"),
    );
    let outbox = MySqlOutbox::new(pool.clone()).table(&outbox_table);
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
    let row: (i16, i32) = sqlx::query_as(&format!("select status, attempts from {outbox_table}"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row, (0, 1));
    sqlx::query(&format!(
        "update {outbox_table} set next_attempt_at = '2000-01-01'"
    ))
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

    let inbox = MySqlInbox::new(&inbox_table);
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
    sqlx::raw_sql(&format!("drop database {db}"))
        .execute(&pool)
        .await
        .unwrap();
}
