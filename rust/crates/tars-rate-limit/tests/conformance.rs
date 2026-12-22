use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::get;
use tars_conformance::{cases, vectors};
use tars_rate_limit::*;
use tower::ServiceExt;

#[test]
fn rate_limit_vectors() {
    let file = vectors("rate-limits");
    for c in cases(&file, "windows") {
        let (start, reset) = window(c["nowMs"].as_u64().unwrap(), c["window"].as_u64().unwrap());
        assert_eq!(
            (start, reset),
            (
                c["windowStart"].as_u64().unwrap(),
                c["reset"].as_u64().unwrap()
            ),
            "{c}"
        );
    }
    for c in cases(&file, "partitions") {
        assert_eq!(
            partition(
                c["tenant"].as_str(),
                c["subject"].as_str(),
                c["ip"].as_str()
            ),
            c["partition"].as_str().unwrap()
        );
    }
    for c in cases(&file, "counterKeys") {
        assert_eq!(
            counter_key(
                c["policy"].as_str().unwrap(),
                c["partition"].as_str().unwrap(),
                c["windowStart"].as_u64().unwrap()
            ),
            c["counterKey"].as_str().unwrap()
        );
    }
    for c in cases(&file, "headers") {
        let policy = Policy::new(
            c["policy"].as_str().unwrap(),
            c["quota"].as_u64().unwrap(),
            c["window"].as_u64().unwrap(),
        );
        let f = policy.fields(c["count"].as_u64().unwrap(), c["nowMs"].as_u64().unwrap());
        let e = &c["expect"];
        assert_eq!(
            (f.policy.as_str(), f.limit.as_str(), f.limited),
            (
                e["rateLimitPolicy"].as_str().unwrap(),
                e["rateLimit"].as_str().unwrap(),
                e["limited"].as_bool().unwrap()
            ),
            "{c}"
        );
        if f.limited {
            assert_eq!(f.retry_after, e["retryAfter"].as_u64().unwrap());
        }
    }
    for c in cases(&file, "policyNames") {
        assert_eq!(
            is_policy_name(c["name"].as_str().unwrap()),
            c["valid"].as_bool().unwrap(),
            "{c}"
        );
    }
}

#[tokio::test]
async fn refuses_past_the_quota() {
    let app = Router::new()
        .route("/x", get(|| async { "ok" }))
        .route_layer(RateLimitLayer::new(
            tars_caching::Cache::memory(),
            Policy::new("default", 2, 60),
        ))
        .layer(tars_http::TarsHttpLayer::default());
    let call = || {
        app.clone()
            .oneshot(Request::get("/x").body(Body::empty()).unwrap())
    };
    let first = call().await.unwrap();
    assert_eq!(first.status(), 200);
    assert!(
        first.headers()["ratelimit"]
            .to_str()
            .unwrap()
            .starts_with("\"default\";a=1;w=")
    );
    assert_eq!(call().await.unwrap().status(), 200);
    let refused = call().await.unwrap();
    assert_eq!(refused.status(), 429);
    assert!(refused.headers().contains_key("retry-after"));
    let body: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(refused.into_body(), 4096)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        (body["code"].as_str(), body["status"].as_u64()),
        (Some("Tars.RateLimited"), Some(429))
    );
}
