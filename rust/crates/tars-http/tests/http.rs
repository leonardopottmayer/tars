use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::routing::{get, post};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tars_core::{FieldError, TarsError};
use tars_http::{HttpError, Json, TarsHttpLayer, TarsHttpOptions, pagination_headers};
use tower::ServiceExt;

#[derive(serde::Deserialize, serde::Serialize)]
struct Order {
    items: Vec<Item>,
}
#[derive(serde::Deserialize, serde::Serialize)]
struct Item {
    sku: String,
}

fn app() -> Router {
    Router::new()
        .route(
            "/orders/{id}",
            get(
                |axum::extract::Path(id): axum::extract::Path<String>| async move {
                    match id.as_str() {
                        "missing" => Err(HttpError::from(TarsError::not_found(
                            "Orders.NotFound",
                            "Order not found.",
                        ))),
                        "invalid" => Err(TarsError::validation(vec![FieldError::new(
                            "#/id", "Bad id.",
                        )])
                        .into()),
                        "boom" => panic!("boom"),
                        _ => Ok(axum::Json(
                            json!({ "id": id, "correlation": tars_context::correlation_id() }),
                        )),
                    }
                },
            ),
        )
        .route(
            "/orders",
            post(|Json(order): Json<Order>| async move { axum::Json(order) }),
        )
        .route(
            "/page",
            get(|| async { (pagination_headers(2, 10, 25), "[]") }),
        )
        .layer(TarsHttpLayer::new(TarsHttpOptions {
            include_trace_id: true,
        }))
}

async fn send(request: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Value) {
    let response = app().oneshot(request).await.unwrap();
    let (parts, body) = response.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes();
    (
        parts.status,
        parts.headers,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn get_req(uri: &str) -> Request<Body> {
    Request::get(uri).body(Body::empty()).unwrap()
}

#[tokio::test]
async fn success_and_context() {
    let (status, headers, body) = send(
        Request::get("/orders/1")
            .header("x-correlation-id", "corr-1")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({ "id": "1", "correlation": "corr-1" }));
    assert_eq!(headers["x-correlation-id"], "corr-1");
}

#[tokio::test]
async fn tars_errors_are_problem_details() {
    let tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    let (status, headers, body) = send(
        Request::get("/orders/missing")
            .header("traceparent", tp)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, 404);
    assert_eq!(headers["content-type"], "application/problem+json");
    assert_eq!(
        body,
        json!({ "type": "about:blank", "title": "Not Found", "status": 404, "detail": "Order not found.", "instance": "/orders/missing",
                "code": "Orders.NotFound", "traceId": "4bf92f3577b34da6a3ce929d0e0e4736" })
    );
    assert_eq!(
        headers["x-correlation-id"],
        "4bf92f3577b34da6a3ce929d0e0e4736"
    );
    let (status, _, body) = send(get_req("/orders/invalid")).await;
    assert_eq!(
        (
            status.as_u16(),
            body["code"].as_str(),
            body["errors"][0]["pointer"].as_str()
        ),
        (400, Some("Tars.Validation"), Some("#/id"))
    );
}

#[tokio::test]
async fn framework_errors_are_problem_details() {
    let (status, _, body) = send(get_req("/nowhere")).await;
    assert_eq!(
        (
            status.as_u16(),
            body["code"].as_str(),
            body["instance"].as_str()
        ),
        (404, Some("Tars.NotFound"), Some("/nowhere"))
    );
    let (status, _, body) = send(Request::delete("/orders/1").body(Body::empty()).unwrap()).await;
    assert_eq!(
        (
            status.as_u16(),
            body["code"].as_str(),
            body["title"].as_str()
        ),
        (405, Some("Tars.HttpError"), Some("Method Not Allowed"))
    );
    let (status, _, body) = send(get_req("/orders/boom")).await;
    assert_eq!(
        (status.as_u16(), body["code"].as_str()),
        (500, Some("Tars.InternalServerError"))
    );
    assert!(body.get("detail").is_none());
}

#[tokio::test]
async fn json_body_errors() {
    let post = |body: &str, json: bool| {
        let mut r = Request::post("/orders");
        if json {
            r = r.header("content-type", "application/json");
        }
        r.body(Body::from(body.to_owned())).unwrap()
    };
    let (status, _, body) = send(post(r#"{"items":[{"sku":1}]}"#, true)).await;
    assert_eq!(
        (status.as_u16(), body["errors"][0]["pointer"].as_str()),
        (400, Some("#/items/0/sku"))
    );
    let (status, _, body) = send(post("{}", false)).await;
    assert_eq!(
        (status.as_u16(), body["code"].as_str()),
        (415, Some("Tars.HttpError"))
    );
    let (status, _, _) = send(post(r#"{"items":[{"sku":"a"}]}"#, true)).await;
    assert_eq!(status, 200);
}

#[tokio::test]
async fn pagination() {
    let (_, headers, _) = send(get_req("/page")).await;
    assert_eq!(
        [
            "x-pagination-page",
            "x-pagination-pagesize",
            "x-pagination-totalcount",
            "x-pagination-totalpages"
        ]
        .map(|h| headers[h].to_str().unwrap().to_owned()),
        ["2", "10", "25", "3"]
    );
}
