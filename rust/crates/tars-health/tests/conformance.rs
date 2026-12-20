use axum::body::Body;
use http_body_util::BodyExt;
use tars_conformance::{cases, vectors};
use tars_health::{CheckResult, Health, HealthStatus, body};
use tower::ServiceExt;

fn status(v: &serde_json::Value) -> HealthStatus {
    serde_json::from_value(v.clone()).unwrap()
}

#[test]
fn outcomes() {
    let file = vectors("health");
    for case in cases(&file, "outcomes") {
        let combined = HealthStatus::combine(case["checks"].as_array().unwrap().iter().map(status));
        assert_eq!(combined, status(&case["status"]));
        assert_eq!(
            u64::from(combined.http_status()),
            case["httpStatus"].as_u64().unwrap()
        );
    }
}

#[test]
fn bodies() {
    let file = vectors("health");
    for case in cases(&file, "bodies") {
        let results: Vec<CheckResult> = case["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| CheckResult {
                name: r["name"].as_str().unwrap().into(),
                status: status(&r["status"]),
                duration_ms: r["durationMs"].as_f64().unwrap(),
            })
            .collect();
        assert_eq!(body(&results), case["body"]);
    }
}

#[tokio::test]
async fn endpoints() {
    let router = Health::new()
        .timeout(std::time::Duration::from_millis(50))
        .check("ok", || async { Ok::<_, std::io::Error>(()) })
        .check("slow", || async {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            Ok::<_, std::io::Error>(())
        })
        .router::<()>();
    let get = |uri: &str| axum::http::Request::get(uri).body(Body::empty()).unwrap();
    let live = router.clone().oneshot(get("/health/live")).await.unwrap();
    assert_eq!(
        (
            live.status().as_u16(),
            live.headers()["content-type"].to_str().unwrap(),
            live.headers()["cache-control"].to_str().unwrap()
        ),
        (200, "application/health+json", "no-store")
    );
    let ready = router.oneshot(get("/health/ready")).await.unwrap();
    assert_eq!(ready.status().as_u16(), 503);
    let json: serde_json::Value =
        serde_json::from_slice(&ready.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(
        (
            json["checks"]["ok"][0]["status"].as_str(),
            json["checks"]["slow"][0]["status"].as_str()
        ),
        (Some("pass"), Some("fail"))
    );
}
