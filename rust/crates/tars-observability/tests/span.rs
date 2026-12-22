use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::get;
use std::io::Write;
use std::sync::{Arc, Mutex};
use tars_observability::RequestSpanLayer;
use tower::ServiceExt;

#[derive(Clone, Default)]
struct Buffer(Arc<Mutex<Vec<u8>>>);

impl Write for Buffer {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().write(data)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn the_request_span_carries_the_correlation_id() {
    let buffer = Buffer::default();
    let writer = buffer.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_current_span(true)
        .with_writer(move || writer.clone())
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let app = Router::new()
        .route("/x", get(|| async { "ok" }))
        .layer(RequestSpanLayer)
        .layer(tars_http::TarsHttpLayer::default());
    let request = Request::get("/x")
        .header("x-correlation-id", "corr-42")
        .body(Body::empty())
        .unwrap();
    assert_eq!(app.oneshot(request).await.unwrap().status(), 200);
    let logs = String::from_utf8(buffer.0.lock().unwrap().clone()).unwrap();
    assert!(
        logs.contains(r#""tars.correlation_id":"corr-42""#),
        "{logs}"
    );
    assert!(
        logs.contains(r#""http.response.status_code":200"#),
        "{logs}"
    );
}
