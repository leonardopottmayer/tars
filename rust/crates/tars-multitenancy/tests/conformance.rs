use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::get;
use tars_conformance::{cases, vectors};
use tars_multitenancy::{CurrentTenant, TenantLayer, TenantOptions, TenantSources, resolve};
use tower::ServiceExt;

#[test]
fn tenant_resolution() {
    let file = vectors("tenant-resolution");
    let options = TenantOptions {
        base_domain: Some(file["baseDomain"].as_str().unwrap().into()),
        ..Default::default()
    };
    for case in cases(&file, "cases") {
        let sources = TenantSources {
            claim: case["claim"].as_str(),
            header: case["header"].as_str(),
            host: case["host"].as_str(),
        };
        match resolve(&sources, &options) {
            Ok(tenant) => assert_eq!(
                tenant.as_deref(),
                case["expect"]["tenant"].as_str(),
                "{case}"
            ),
            Err(error) => assert_eq!(
                Some(error.code()),
                case["expect"]["error"].as_str(),
                "{case}"
            ),
        }
    }
}

#[tokio::test]
async fn layer_and_extractor() {
    let app = Router::new()
        .route(
            "/t",
            get(|CurrentTenant(t): CurrentTenant| async move { t }),
        )
        .layer(TenantLayer::new(TenantOptions {
            base_domain: Some("app.example.com".into()),
            ..Default::default()
        }))
        .layer(tars_http::TarsHttpLayer::default());
    let call = |host: &str, header: Option<&str>| {
        let mut r = Request::get("/t").header("host", host);
        if let Some(h) = header {
            r = r.header("x-tenant-key", h);
        }
        app.clone().oneshot(r.body(Body::empty()).unwrap())
    };
    let ok = call("acme.app.example.com:8080", None).await.unwrap();
    assert_eq!(
        axum::body::to_bytes(ok.into_body(), 100).await.unwrap(),
        "acme"
    );
    assert_eq!(call("app.example.com", None).await.unwrap().status(), 400);
    assert_eq!(
        call("acme.app.example.com", Some("globex"))
            .await
            .unwrap()
            .status(),
        403
    );
}
