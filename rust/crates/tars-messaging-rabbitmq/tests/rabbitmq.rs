//! Against a real RabbitMQ: skipped without RABBITMQ_URL.

use std::sync::Arc;
use std::time::Duration;
use tars_messaging::{Bus, BusOptions, EventDefinition, EventEnvelope, PublishOptions};
use tars_messaging_rabbitmq::RabbitMqTransport;
use tokio::sync::mpsc;

#[tokio::test]
async fn publishes_and_consumes() {
    let Ok(url) = std::env::var("RABBITMQ_URL") else {
        return;
    };
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let transport = Arc::new(
        RabbitMqTransport::connect(&url, format!("tars-rust-test-{suffix}"), 4)
            .await
            .unwrap(),
    );
    transport.ping().unwrap();
    let bus = Bus::new(
        transport,
        BusOptions {
            retries: 0,
            ..BusOptions::new("tars/tests")
        },
    );
    let placed = EventDefinition::new(format!("tests.order-placed-{suffix}")).unwrap();
    let keyed = EventDefinition::new(format!("tests.interaction-{suffix}"))
        .unwrap()
        .keyed();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let t = tx.clone();
    bus.subscribe(
        &placed,
        None,
        move |data: serde_json::Value, _: EventEnvelope| {
            let t = t.clone();
            async move {
                t.send(data["id"].to_string()).unwrap();
                Ok(())
            }
        },
    )
    .unwrap();
    bus.subscribe(
        &keyed,
        Some("agenda.*"),
        move |_: serde_json::Value, e: EventEnvelope| {
            let t = tx.clone();
            async move {
                t.send(e.routing_key).unwrap();
                Ok(())
            }
        },
    )
    .unwrap();
    bus.start().await.unwrap();
    bus.publish(
        &placed,
        &serde_json::json!({ "id": 7 }),
        PublishOptions::default(),
    )
    .await
    .unwrap();
    for key in ["finances.x", "agenda.done"] {
        bus.publish(
            &keyed,
            &serde_json::json!({}),
            PublishOptions {
                key: Some(key.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    }
    let mut got = Vec::new();
    for _ in 0..2 {
        got.push(
            tokio::time::timeout(Duration::from_secs(10), rx.recv())
                .await
                .unwrap()
                .unwrap(),
        );
    }
    got.sort();
    assert_eq!(
        got,
        vec![
            "7".to_owned(),
            format!("tests.interaction-{suffix}.agenda.done")
        ]
    );
    assert!(
        tokio::time::timeout(Duration::from_millis(300), rx.recv())
            .await
            .is_err(),
        "the other key is not bound"
    );
    bus.close().await.unwrap();
}
