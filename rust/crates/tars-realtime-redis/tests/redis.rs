use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tars_realtime::{RealtimeHub, RealtimeTarget};
use tars_realtime_redis::RedisBackplane;

// Runs against a real Redis when REDIS_URL is set (CI starts one).
#[tokio::test]
async fn instances_share_messages() {
    let Ok(url) = std::env::var("REDIS_URL") else {
        return;
    };
    let channel = format!("tars:realtime:test:{}", std::process::id());
    let hub = || async {
        let backplane = RedisBackplane::connect(&url, Some(&channel)).await.unwrap();
        let hub = RealtimeHub::builder()
            .backplane(Arc::new(backplane))
            .build();
        hub.start().await.unwrap();
        hub
    };
    let (a, b) = (hub().await, hub().await);
    let (_c, mut received) = b.connect(Some("acme".into()), Some("42".into()));
    let target = RealtimeTarget {
        tenant: Some("acme".into()),
        ..RealtimeTarget::user("42")
    };
    let sent = a
        .publish(target, "orders.order-paid", json!({ "orderId": "42" }))
        .await
        .unwrap();
    let got = tokio::time::timeout(Duration::from_secs(5), received.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(got, sent);
}
