use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::routing::get;
use std::sync::Arc;
use tars_feature_flags::*;
use tower::ServiceExt;

fn catalog() -> FeatureFlagCatalog {
    FeatureFlagCatalog::new([vec![
        FeatureFlagDefinition::new("finances"),
        FeatureFlagDefinition::new("finances.import").child_of("finances"),
        FeatureFlagDefinition::new("beta").default_off(),
    ]])
    .unwrap()
}

#[test]
fn catalog_refuses_typos() {
    let bad = |defs: Vec<FeatureFlagDefinition>| FeatureFlagCatalog::new([defs]).unwrap_err();
    assert!(bad(vec![FeatureFlagDefinition::new(" ")]).contains("blank"));
    assert!(
        bad(vec![
            FeatureFlagDefinition::new("a"),
            FeatureFlagDefinition::new("a")
        ])
        .contains("twice")
    );
    assert!(bad(vec![FeatureFlagDefinition::new("a").child_of("b")]).contains("unknown parent"));
    assert!(
        bad(vec![
            FeatureFlagDefinition::new("a").child_of("b"),
            FeatureFlagDefinition::new("b").child_of("a"),
        ])
        .contains("cycle")
    );
}

#[tokio::test]
async fn parents_overrides_and_reasons() {
    let store = Arc::new(MemoryFeatureFlagStore::default());
    let flags = FeatureFlags::new(catalog(), store.clone());
    let state = |all: &[FeatureFlagState], k: &str| {
        let s = all.iter().find(|s| s.definition.key == k).unwrap().clone();
        (s.enabled, s.reason())
    };
    let all = flags.all().await.unwrap();
    assert_eq!(state(&all, "finances.import"), (true, Reason::Default));
    assert_eq!(state(&all, "beta"), (false, Reason::Default));

    store.set("finances", Some(false));
    assert!(
        flags.is_enabled("finances.import").await,
        "cached until invalidated"
    );
    flags.invalidate().await.unwrap();
    let all = flags.all().await.unwrap();
    assert_eq!(state(&all, "finances"), (false, Reason::Static));
    assert_eq!(state(&all, "finances.import"), (false, Reason::Disabled));
    assert!(!flags.is_enabled("unknown").await);
}

#[tokio::test]
async fn layer_answers_feature_disabled() {
    let store = Arc::new(MemoryFeatureFlagStore::default());
    let flags = Arc::new(FeatureFlags::new(catalog(), store));
    let app = |key: &'static str| {
        Router::new()
            .route("/", get(|| async { "ok" }))
            .route_layer(FeatureLayer::new(flags.clone(), [key]))
    };
    let call = |router: Router| async move {
        router
            .oneshot(Request::get("/").body(Body::empty()).unwrap())
            .await
            .unwrap()
    };
    assert_eq!(call(app("finances")).await.status(), StatusCode::OK);
    let response = call(app("beta")).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    assert!(String::from_utf8_lossy(&body).contains("Tars.FeatureDisabled"));
}
