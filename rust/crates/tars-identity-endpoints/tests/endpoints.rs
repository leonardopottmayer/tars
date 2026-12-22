//! The flows end to end, behind the user context, as the Node tests drive them.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Map, Value, json};
use std::sync::{Arc, Mutex};
use tars_identity::*;
use tars_identity_endpoints::*;
use tars_user_context::UserContextLayer;
use tower::ServiceExt;

fn app(mode: DeliveryMode, sent: Arc<Mutex<Vec<String>>>) -> axum::Router {
    let issuer = TokenIssuer::new("http://auth.test", SigningKey::generate_es256("k1"));
    let verifier = TokenVerifier::new(
        VerifierOptions::new("http://auth.test", "app"),
        KeySource::Static(issuer.jwks()),
    );
    let revocations: Arc<dyn RevocationStore> = Arc::new(MemoryRevocationStore::default());
    let mut e = IdentityEndpoints::new(issuer, vec!["app".into()], "tars");
    e.refresh = Some(RefreshTokens::new(MemoryRefreshTokenStore::default()));
    e.password = Some(Arc::new(|(user, pass): (String, String)| {
        let ok = user == "ana" && pass == "pw";
        Box::pin(async move {
            let claims = json!({ "tenant_key": "acme" }).as_object().unwrap().clone();
            Ok(ok.then(|| AuthenticationResult {
                subject: "u-ana".into(),
                claims,
                session_version: None,
            }))
        })
    }));
    e.api_key = Some(Arc::new(|key: String| {
        Box::pin(async move {
            Ok((key == "key-1").then(|| AuthenticationResult {
                subject: "u-bot".into(),
                ..Default::default()
            }))
        })
    }));
    e.magic_link = Some(MagicLinkFlow {
        links: MagicLinks::new(MemoryMagicLinkStore::default()),
        send: Arc::new(move |_, url, _| {
            sent.lock().unwrap().push(url);
            Box::pin(async { Ok(()) })
        }),
        resolve: Arc::new(|payload: Map<String, Value>| {
            let ok = payload["target"] == "ana@example.com";
            Box::pin(async move {
                Ok(ok.then(|| AuthenticationResult {
                    subject: "u-ana".into(),
                    ..Default::default()
                }))
            })
        }),
        base_url: "https://app.test/sign-in".parse().unwrap(),
        token_parameter: "token".into(),
    });
    e.revocation = Some(revocations.clone());
    e.delivery.mode = mode;
    e.allowed_return_url_origins = vec!["https://app.test".into()];
    axum::Router::new().nest("/identity", e.router()).layer(
        UserContextLayer::new(verifier)
            .cookie("tars.at")
            .revocation(revocations),
    )
}

async fn post(
    app: &axum::Router,
    path: &str,
    body: Option<Value>,
    headers: &[(&str, &str)],
) -> (StatusCode, axum::http::HeaderMap, Value) {
    let mut request = Request::builder()
        .method("POST")
        .uri(path)
        .header("content-type", "application/json");
    for (k, v) in headers {
        request = request.header(*k, *v);
    }
    let request = request
        .body(body.map_or(Body::empty(), |b| Body::from(b.to_string())))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let (status, headers) = (response.status(), response.headers().clone());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        headers,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn password_refresh_and_sign_out_with_headers() {
    let app = app(DeliveryMode::Header, Default::default());
    let (status, headers, body) = post(
        &app,
        "/identity/sign-in/password",
        Some(json!({ "username": "ana", "password": "pw" })),
        &[],
    )
    .await;
    assert_eq!(
        (status, body["message"].as_str()),
        (StatusCode::OK, Some("Signed in."))
    );
    assert_eq!(headers["cache-control"], "no-store");
    let access = headers["authorization"].to_str().unwrap().to_owned();
    let refresh = headers["x-refresh-token"].to_str().unwrap().to_owned();
    assert!(access.starts_with("Bearer ey") && refresh.contains(':'));

    assert_eq!(
        post(
            &app,
            "/identity/sign-in/password",
            Some(json!({ "username": "ana", "password": "no" })),
            &[]
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    let (status, _, problem) = post(
        &app,
        "/identity/sign-in/password",
        Some(json!({ "username": "ana" })),
        &[],
    )
    .await;
    assert_eq!(
        (status, problem["detail"].as_str()),
        (
            StatusCode::BAD_REQUEST,
            Some("Username and Password are required.")
        )
    );
    let long = "x".repeat(257);
    assert_eq!(
        post(
            &app,
            "/identity/sign-in/password",
            Some(json!({ "username": long, "password": "pw" })),
            &[]
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );

    let (status, headers, _) = post(
        &app,
        "/identity/refresh",
        None,
        &[("x-refresh-token", &refresh)],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let rotated = headers["x-refresh-token"].to_str().unwrap().to_owned();
    assert_ne!(rotated, refresh);
    assert_eq!(
        post(
            &app,
            "/identity/refresh",
            None,
            &[("x-refresh-token", &refresh)]
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED,
        "spent"
    );

    assert_eq!(
        post(&app, "/identity/sign-out", None, &[]).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, _, body) = post(
        &app,
        "/identity/sign-out",
        None,
        &[("authorization", &access)],
    )
    .await;
    assert_eq!(
        (status, body["message"].as_str()),
        (StatusCode::OK, Some("Signed out."))
    );
    assert_eq!(
        post(
            &app,
            "/identity/sign-out",
            None,
            &[("authorization", &access)]
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED,
        "the jti is revoked"
    );
}

#[tokio::test]
async fn api_keys_cookies_and_the_body() {
    let app = app(DeliveryMode::Hybrid, Default::default());
    let (_, headers, _) = post(
        &app,
        "/identity/sign-in/api-key",
        None,
        &[("x-api-key", "key-1"), ("x-client-type", "web")],
    )
    .await;
    let cookies: Vec<_> = headers
        .get_all("set-cookie")
        .iter()
        .map(|v| v.to_str().unwrap().to_owned())
        .collect();
    assert!(
        cookies[0].starts_with("tars.at=ey")
            && cookies[0].contains("HttpOnly; Secure; SameSite=Lax"),
        "{cookies:?}"
    );
    let refresh = cookies[1].split(';').next().unwrap().to_owned();
    assert!(refresh.contains("%3A"));
    let (status, headers, _) = post(
        &app,
        "/identity/refresh",
        None,
        &[("cookie", &refresh), ("x-client-type", "web")],
    )
    .await;
    assert_eq!(
        (status, headers.get_all("set-cookie").iter().count()),
        (StatusCode::OK, 2)
    );
    assert_eq!(
        post(
            &app,
            "/identity/sign-in/api-key",
            None,
            &[("x-api-key", "nope")]
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        post(&app, "/identity/sign-in/api-key", None, &[]).await.0,
        StatusCode::BAD_REQUEST
    );

    let app = self::app(DeliveryMode::Body, Default::default());
    let (_, _, body) = post(
        &app,
        "/identity/sign-in/api-key",
        None,
        &[("x-api-key", "key-1")],
    )
    .await;
    assert_eq!(body["token_type"], "Bearer");
    assert!(
        body["access_token"].as_str().unwrap().starts_with("ey")
            && body["refresh_token"].is_string()
    );
}

#[tokio::test]
async fn magic_links() {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let app = app(DeliveryMode::Header, sent.clone());
    let request = json!({ "target": "ana@example.com", "returnUrl": "https://app.test/home" });
    let (status, _, body) = post(
        &app,
        "/identity/sign-in/magic-link/request",
        Some(request),
        &[],
    )
    .await;
    assert_eq!(
        (status, body["message"].as_str()),
        (StatusCode::OK, Some("Magic link sent."))
    );
    let url: url::Url = sent.lock().unwrap()[0].parse().unwrap();
    let token = url
        .query_pairs()
        .find(|(k, _)| k == "token")
        .unwrap()
        .1
        .into_owned();

    for bad in ["//evil.test", "https://evil.test/x", "javascript:alert(1)"] {
        let request = json!({ "target": "ana@example.com", "returnUrl": bad });
        assert_eq!(
            post(
                &app,
                "/identity/sign-in/magic-link/request",
                Some(request),
                &[]
            )
            .await
            .0,
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }
    let (status, headers, _) = post(
        &app,
        "/identity/sign-in/magic-link/consume",
        Some(json!({ "token": token })),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(headers.contains_key("authorization"));
    assert_eq!(
        post(
            &app,
            "/identity/sign-in/magic-link/consume",
            Some(json!({ "token": token })),
            &[]
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED,
        "single use"
    );
}
