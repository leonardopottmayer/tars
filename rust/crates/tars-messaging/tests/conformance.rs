use std::sync::{Arc, Mutex};
use std::time::Duration;
use tars_conformance::{cases, vectors};
use tars_messaging::*;

#[test]
fn names_and_routing_keys() {
    let file = vectors("event-names");
    for c in cases(&file, "cases") {
        assert_eq!(
            is_event_name(c["name"].as_str().unwrap()),
            c["valid"].as_bool().unwrap(),
            "{c}"
        );
    }
    let file = vectors("routing-keys");
    for c in cases(&file, "cases") {
        let got = routing_key(c["name"].as_str().unwrap(), c["suffix"].as_str());
        match c["key"].as_str() {
            Some(key) => assert_eq!(got.unwrap(), key),
            None => assert!(got.is_err(), "{c}"),
        }
    }
    assert!(matches_topic(
        "inbound.interaction.agenda.#",
        "inbound.interaction.agenda.task_done"
    ));
    assert!(matches_topic("a.#", "a"));
    assert!(!matches_topic("a.*", "a.b.c"));
}

#[test]
fn envelopes() {
    let file = vectors("event-envelopes");
    for c in cases(&file, "cases") {
        let event: EventEnvelope = serde_json::from_value(c["event"].clone()).unwrap();
        for (format, key) in [
            (&TarsFormat as &dyn EventFormat, "tars"),
            (&CloudEventsFormat, "cloudevents"),
        ] {
            let written: serde_json::Value =
                serde_json::from_str(&format.write(&event).unwrap()).unwrap();
            assert_eq!(written, c[key], "{} {key}", c["title"]);
            assert_eq!(
                format.read(&c[key].to_string()).unwrap(),
                event,
                "{} {key}",
                c["title"]
            );
        }
    }
}

#[tokio::test]
async fn bus_delivers_retries_and_dead_letters() {
    let transport = Arc::new(MemoryTransport::default());
    let bus = Bus::new(
        transport.clone(),
        BusOptions {
            retry_delay: Duration::from_millis(1),
            ..BusOptions::new("pandora/orders")
        },
    );
    let placed = EventDefinition::new("orders.order-placed").unwrap();
    let interaction = EventDefinition::new("inbound.interaction")
        .unwrap()
        .keyed()
        .format(Arc::new(CloudEventsFormat));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    bus.subscribe(
        &placed,
        None,
        move |data: serde_json::Value, e: EventEnvelope| {
            let s = s.clone();
            async move {
                s.lock().unwrap().push((
                    data["id"].as_u64().unwrap(),
                    e.correlation_id,
                    tars_context::correlation_id(),
                    tars_multitenancy::current_tenant(),
                ));
                if data["id"] == 2 {
                    Err("boom".into())
                } else {
                    Ok(())
                }
            }
        },
    )
    .unwrap();
    let keys = Arc::new(Mutex::new(Vec::new()));
    let k = keys.clone();
    bus.subscribe(
        &interaction,
        Some("agenda.#"),
        move |_: serde_json::Value, e: EventEnvelope| {
            let k = k.clone();
            async move {
                k.lock().unwrap().push(e.routing_key);
                Ok(())
            }
        },
    )
    .unwrap();
    bus.start().await.unwrap();

    let context = tars_context::Context {
        correlation_id: "corr-1".into(),
        trace_id: None,
    };
    tars_context::scope(context, async {
        let tenant = PublishOptions {
            tenant_key: Some("acme".into()),
            ..Default::default()
        };
        bus.publish(&placed, &serde_json::json!({ "id": 1 }), tenant)
            .await
            .unwrap();
        bus.publish(
            &placed,
            &serde_json::json!({ "id": 2 }),
            PublishOptions::default(),
        )
        .await
        .unwrap();
    })
    .await;
    for key in ["agenda.task_done", "finances.x"] {
        bus.publish(
            &interaction,
            &serde_json::json!({}),
            PublishOptions {
                key: Some(key.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    }
    assert!(
        bus.publish(&interaction, &1, PublishOptions::default())
            .await
            .is_err(),
        "a keyed event needs a key"
    );

    let seen = seen.lock().unwrap().clone();
    assert_eq!(
        seen[0],
        (
            1,
            Some("corr-1".into()),
            Some("corr-1".into()),
            Some("acme".into())
        )
    );
    assert_eq!(
        seen.iter().filter(|s| s.0 == 2).count(),
        4,
        "the first attempt and 3 retries"
    );
    assert_eq!(transport.dead_letters().len(), 1);
    assert_eq!(
        *keys.lock().unwrap(),
        vec!["inbound.interaction.agenda.task_done".to_owned()]
    );
    assert_eq!(
        transport.published()[2].content_type,
        "application/cloudevents+json"
    );
}
