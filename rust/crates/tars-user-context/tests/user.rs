use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::get;
use tars_identity::{
    KeySource, SigningKey, TokenIssuer, TokenRequest, TokenVerifier, VerifierOptions,
};
use tars_user_context::{CurrentUser, UserContextLayer, current_user};
use tower::ServiceExt;

fn setup() -> (TokenIssuer, Router) {
    let issuer = TokenIssuer::new("https://issuer.example", SigningKey::generate_es256("k1"));
    let verifier = TokenVerifier::new(
        VerifierOptions::new("https://issuer.example", "orders-api"),
        KeySource::Static(issuer.jwks()),
    );
    let app = Router::new()
        .route(
            "/me",
            get(|CurrentUser(user): CurrentUser| async move {
                format!("{} {}", user.id, current_user().unwrap().client_id)
            }),
        )
        .route(
            "/maybe",
            get(|user: Option<CurrentUser>| async move {
                user.map(|u| u.0.id).unwrap_or_else(|| "anonymous".into())
            }),
        )
        .layer(UserContextLayer::new(verifier).cookie("tars.at"))
        .layer(tars_http::TarsHttpLayer::default());
    (issuer, app)
}

async fn call(
    app: &Router,
    uri: &str,
    header: Option<(&str, String)>,
) -> (u16, String, Option<String>) {
    let mut request = Request::get(uri);
    if let Some((name, value)) = header {
        request = request.header(name, value);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status().as_u16();
    let www = response
        .headers()
        .get("www-authenticate")
        .map(|v| v.to_str().unwrap().to_owned());
    let body = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    (status, String::from_utf8(body.to_vec()).unwrap(), www)
}

#[tokio::test]
async fn authenticates_requests() {
    let (issuer, app) = setup();
    let token = issuer.issue(&TokenRequest {
        subject: "user-1".into(),
        client_id: "web".into(),
        audience: vec!["orders-api".into()],
        ..Default::default()
    });
    assert_eq!(
        call(
            &app,
            "/me",
            Some(("authorization", format!("Bearer {token}")))
        )
        .await
        .1,
        "user-1 web"
    );
    assert_eq!(
        call(
            &app,
            "/me",
            Some(("cookie", format!("a=b; tars.at={token}")))
        )
        .await
        .1,
        "user-1 web"
    );
    assert_eq!(call(&app, "/maybe", None).await.1, "anonymous");
    let (status, body, _) = call(&app, "/me", None).await;
    assert_eq!(status, 401);
    assert!(body.contains("Tars.Unauthorized"));
    let (status, _, www) = call(
        &app,
        "/maybe",
        Some(("authorization", "Bearer nope".into())),
    )
    .await;
    assert_eq!(
        (status, www.as_deref()),
        (401, Some("Bearer error=\"invalid_token\""))
    );
    assert_eq!(
        call(&app, "/maybe", Some(("authorization", "Basic abc".into())))
            .await
            .0,
        401
    );
}
