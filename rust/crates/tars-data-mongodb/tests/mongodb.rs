//! Against a real MongoDB replica set: skipped without MONGODB_URL.

use async_trait::async_trait;
use mongodb::bson::{Document, doc};
use std::sync::{Arc, Mutex};
use tars_data::{OutboxRelay, RelayOptions};
use tars_data_mongodb::{MongoInbox, MongoOutbox, create_outbox_indexes};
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
    let Ok(url) = std::env::var("MONGODB_URL") else {
        return;
    };
    let client = mongodb::Client::with_uri_str(&url).await.unwrap();
    let db = client.database(&format!("tars_test_{}", uuid::Uuid::new_v4().simple()));
    create_outbox_indexes(&db, "tars_outbox_message")
        .await
        .unwrap();
    // A collection must exist before a transaction writes to it.
    db.create_collection("tars_inbox_message").await.unwrap();
    let outbox = MongoOutbox::new(&db);
    let bus = Bus::new(
        Arc::new(MemoryTransport::default()),
        BusOptions::new("tars/tests"),
    );
    let placed = EventDefinition::new("orders.order-placed").unwrap();

    let mut session = client.start_session().await.unwrap();
    session.start_transaction().await.unwrap();
    outbox
        .publish(
            &mut session,
            &bus,
            &placed,
            &serde_json::json!({ "id": 1 }),
            PublishOptions::default(),
        )
        .await
        .unwrap();
    session.abort_transaction().await.unwrap();
    session.start_transaction().await.unwrap();
    outbox
        .publish(
            &mut session,
            &bus,
            &placed,
            &serde_json::json!({ "id": 2 }),
            PublishOptions::default(),
        )
        .await
        .unwrap();
    session.commit_transaction().await.unwrap();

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
    let messages = db.collection::<Document>("tars_outbox_message");
    let row = messages.find_one(doc! {}).await.unwrap().unwrap();
    assert_eq!(
        (
            row.get_i32("status").unwrap(),
            row.get_i32("attempts").unwrap()
        ),
        (0, 1)
    );
    messages
        .update_many(
            doc! {},
            doc! { "$set": { "next_attempt_at": mongodb::bson::DateTime::from_millis(0) } },
        )
        .await
        .unwrap();
    assert_eq!(relay.drain_once().await.unwrap(), 1);
    let sent = transport.inner.published();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].body.contains("\"id\":2"));
    assert_eq!(
        relay.drain_once().await.unwrap(),
        0,
        "dispatched documents are not sent again"
    );

    let inbox = MongoInbox::new(&db);
    session.start_transaction().await.unwrap();
    assert!(
        inbox
            .claim(
                &mut session,
                "billing.charge",
                &sent[0].event_id,
                &sent[0].name
            )
            .await
            .unwrap()
    );
    session.commit_transaction().await.unwrap();
    session.start_transaction().await.unwrap();
    assert!(
        !inbox
            .claim(
                &mut session,
                "billing.charge",
                &sent[0].event_id,
                &sent[0].name
            )
            .await
            .unwrap()
    );
    assert!(
        inbox
            .claim(&mut session, "audit.log", &sent[0].event_id, &sent[0].name)
            .await
            .unwrap()
    );
    session.commit_transaction().await.unwrap();
    db.drop().await.unwrap();
}
