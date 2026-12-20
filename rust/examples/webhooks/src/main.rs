//! The API of the .NET and Node webhooks examples, Standard Webhooks only (RFC 9421 isn't ported, DECISIONS 21):
//! POST /endpoints, POST /orders/{id}/paid, POST /dispatch, POST /hooks/standard, GET /received.
//! Listens on TARS_LISTEN (default 127.0.0.1:5080). State is in memory: an application keeps it in the outbox.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tars_core::{ErrorType, TarsError};
use tars_http::HttpError;
use tars_webhooks::{Endpoint, Outcome, SigningKey, TrustedKey, WebhookVerifier};

/// The secret the .NET and Node examples share.
const STANDARD_SECRET: &str = "whsec_ZXhhbXBsZS1zdGFuZGFyZC1zZWNyZXQtMzItYnl0ZXM=";

#[derive(Serialize, Clone)]
struct Received {
    source: &'static str,
    id: String,
    body: String,
}

#[derive(Default)]
struct App {
    endpoints: Vec<Endpoint>,
    /// (message id, body) per endpoint index, not delivered yet.
    pending: Vec<(usize, String, Vec<u8>)>,
    received: Vec<Received>,
}

type Shared = Arc<Mutex<App>>;

#[derive(Deserialize)]
struct NewEndpoint {
    url: String,
    scheme: String,
    secret: String,
}

async fn add_endpoint(
    State(app): State<Shared>,
    tars_http::Json(e): tars_http::Json<NewEndpoint>,
) -> Result<Json<serde_json::Value>, HttpError> {
    if e.scheme != "StandardWebhooks" {
        return Err(TarsError::of(ErrorType::Validation)
            .with_detail("Only StandardWebhooks is supported in Rust.")
            .into());
    }
    let key = SigningKey::v1(&e.secret)?;
    app.lock().unwrap().endpoints.push(Endpoint {
        url: e.url,
        keys: vec![key],
    });
    Ok(Json(
        serde_json::json!({ "id": uuid::Uuid::new_v4().to_string() }),
    ))
}

async fn order_paid(State(app): State<Shared>, Path(id): Path<String>) -> StatusCode {
    let body = serde_json::json!({
        "type": "orders.order-paid",
        "version": 1,
        "timestamp": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "data": { "orderId": id },
    });
    let mut app = app.lock().unwrap();
    let message = uuid::Uuid::now_v7().to_string();
    let bytes = serde_json::to_vec(&body).unwrap();
    for i in 0..app.endpoints.len() {
        app.pending.push((i, message.clone(), bytes.clone()));
    }
    StatusCode::ACCEPTED
}

async fn dispatch(State(app): State<Shared>) -> Json<serde_json::Value> {
    let (pending, endpoints) = {
        let mut app = app.lock().unwrap();
        (std::mem::take(&mut app.pending), app.endpoints.clone())
    };
    let client = tars_webhooks::client();
    let mut sent = 0;
    for (i, id, body) in pending {
        if tars_webhooks::deliver(&client, &endpoints[i], &id, &body, 1)
            .await
            .outcome
            == Outcome::Delivered
        {
            sent += 1;
        } else {
            app.lock().unwrap().pending.push((i, id, body));
        }
    }
    Json(serde_json::json!({ "sent": sent }))
}

async fn receive(
    State((app, verifier)): State<(Shared, Arc<WebhookVerifier>)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, HttpError> {
    verifier.verify_headers(&headers, &body)?;
    let id = headers
        .get("webhook-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let mut app = app.lock().unwrap();
    // Delivery is at-least-once: a repeated id is acknowledged, not processed again.
    if !app.received.iter().any(|r| r.id == id) {
        app.received.push(Received {
            source: "standard",
            id,
            body: String::from_utf8_lossy(&body).into_owned(),
        });
    }
    Ok(StatusCode::NO_CONTENT)
}

#[tokio::main]
async fn main() {
    let app: Shared = Arc::default();
    let verifier = Arc::new(WebhookVerifier::new(
        vec![TrustedKey::v1(STANDARD_SECRET).unwrap()],
        None,
    ));
    let router =
        Router::new()
            .route(
                "/hooks/standard",
                post(receive).with_state((app.clone(), verifier)),
            )
            .route("/endpoints", post(add_endpoint))
            .route("/orders/{id}/paid", post(order_paid))
            .route("/dispatch", post(dispatch))
            .route(
                "/received",
                get(|State(app): State<Shared>| async move {
                    Json(app.lock().unwrap().received.clone())
                }),
            )
            .with_state(app)
            .layer(tars_http::TarsHttpLayer::default());
    let address = std::env::var("TARS_LISTEN").unwrap_or_else(|_| "127.0.0.1:5080".into());
    let listener = tokio::net::TcpListener::bind(&address)
        .await
        .expect("bind TARS_LISTEN");
    println!("listening on http://{address}");
    axum::serve(listener, router).await.unwrap();
}
