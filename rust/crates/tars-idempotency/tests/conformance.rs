use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::post;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use tars_conformance::{cases, vectors};
use tars_idempotency::*;
use tower::ServiceExt;

#[test]
fn idempotency_vectors() {
    let file = vectors("idempotency");
    for c in cases(&file, "fingerprints") {
        assert_eq!(
            fingerprint(
                c["method"].as_str().unwrap(),
                c["target"].as_str().unwrap(),
                c["body"].as_str().unwrap().as_bytes()
            ),
            c["fingerprint"].as_str().unwrap(),
            "{c}"
        );
    }
    for c in cases(&file, "storageKeys") {
        assert_eq!(
            storage_key(
                c["tenant"].as_str(),
                c["subject"].as_str(),
                c["key"].as_str().unwrap()
            ),
            c["storageKey"].as_str().unwrap()
        );
    }
    for c in cases(&file, "headers") {
        match parse_key(c["header"].as_str().unwrap()) {
            Ok(key) => assert_eq!(Some(key.as_str()), c["expect"]["key"].as_str()),
            Err(e) => assert_eq!(Some(e.code()), c["expect"]["error"].as_str()),
        }
    }
    for c in cases(&file, "outcomes") {
        let stored = c["stored"].as_object().map(|s| {
            let state = if s["state"] == "completed" {
                State::Completed
            } else {
                State::InProgress
            };
            (state, s["sameRequest"].as_bool().unwrap())
        });
        let got = match decide(
            c["required"].as_bool().unwrap(),
            c["header"].as_str(),
            stored,
        ) {
            Outcome::Run => serde_json::json!("run"),
            Outcome::RunWithout => serde_json::json!("run-without"),
            Outcome::Replay => serde_json::json!("replay"),
            Outcome::Refuse(e) => serde_json::json!({ "error": e.code() }),
        };
        assert_eq!(got, c["expect"], "{c}");
    }
    for c in cases(&file, "kept") {
        assert_eq!(
            is_kept(c["status"].as_u64().unwrap() as u16),
            c["kept"].as_bool().unwrap()
        );
    }
}

#[tokio::test]
async fn replays_the_first_answer() {
    let runs = Arc::new(AtomicUsize::new(0));
    let counter = runs.clone();
    let app = Router::new()
        .route(
            "/orders",
            post(move || async move {
                (
                    axum::http::StatusCode::CREATED,
                    format!("order-{}", counter.fetch_add(1, Ordering::SeqCst)),
                )
            }),
        )
        .route_layer(IdempotencyLayer::new(tars_caching::Cache::memory()).required())
        .layer(tars_http::TarsHttpLayer::default());
    let call = |key: Option<&str>, body: &str| {
        let mut r = Request::post("/orders");
        if let Some(k) = key {
            r = r.header("idempotency-key", k);
        }
        app.clone()
            .oneshot(r.body(Body::from(body.to_owned())).unwrap())
    };
    let first = call(Some("k1"), "{}").await.unwrap();
    assert_eq!(first.status(), 201);
    let again = call(Some("\"k1\""), "{}").await.unwrap();
    assert_eq!(
        (
            again.status().as_u16(),
            again.headers()["idempotent-replayed"].to_str().unwrap()
        ),
        (201, "true")
    );
    assert_eq!(
        axum::body::to_bytes(again.into_body(), 100).await.unwrap(),
        "order-0"
    );
    assert_eq!(call(Some("k1"), "{\"x\":1}").await.unwrap().status(), 422);
    assert_eq!(call(None, "{}").await.unwrap().status(), 400);
    assert_eq!(runs.load(Ordering::SeqCst), 1);
}
