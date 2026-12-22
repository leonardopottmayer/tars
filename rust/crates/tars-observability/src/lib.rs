//! Observability over `tracing`: [`RequestSpanLayer`] opens a span per request with the method, path, status and
//! `tars.correlation_id` (the name the .NET and Node packages use); [`init_logs`] writes JSON logs that carry the
//! fields of the spans they're in. Export to OpenTelemetry is the app's choice of `tracing` layer (DECISIONS 22).

use axum::body::Body;
use axum::http::Request;
use axum::response::Response;
use futures::future::BoxFuture;
use std::convert::Infallible;
use std::task::{Context, Poll};
use tower::{Layer, Service};
use tracing::Instrument;

/// The span field and log field holding the correlation id (spec/headers.md).
pub const CORRELATION_ATTRIBUTE: &str = "tars.correlation_id";

/// JSON logs to stdout, filtered by `RUST_LOG` (default `info`), with the current spans' fields on every line.
/// Fails when a global subscriber is already set.
pub fn init_logs() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    tracing_subscriber::fmt()
        .json()
        .with_current_span(true)
        .with_span_list(false)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .try_init()
}

/// A span per request. Put it inside `TarsHttpLayer`, so the correlation id is known.
#[derive(Debug, Clone, Copy, Default)]
pub struct RequestSpanLayer;

impl<S> Layer<S> for RequestSpanLayer {
    type Service = RequestSpan<S>;
    fn layer(&self, inner: S) -> Self::Service {
        RequestSpan { inner }
    }
}

#[derive(Debug, Clone)]
pub struct RequestSpan<S> {
    inner: S,
}

impl<S> Service<Request<Body>> for RequestSpan<S>
where
    S: Service<Request<Body>, Response = Response, Error = Infallible> + Send + 'static,
    S::Future: Send + 'static,
{
    type Response = Response;
    type Error = Infallible;
    type Future = BoxFuture<'static, Result<Response, Infallible>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: Request<Body>) -> Self::Future {
        let span = tracing::info_span!(
            "http.request",
            "http.request.method" = %request.method(),
            "url.path" = request.uri().path(),
            "tars.correlation_id" = tars_context::correlation_id().as_deref(),
            "http.response.status_code" = tracing::field::Empty,
        );
        let future = self.inner.call(request);
        Box::pin(
            async move {
                let response = future.await?;
                tracing::Span::current()
                    .record("http.response.status_code", response.status().as_u16());
                tracing::info!("request finished");
                Ok(response)
            }
            .instrument(span),
        )
    }
}
