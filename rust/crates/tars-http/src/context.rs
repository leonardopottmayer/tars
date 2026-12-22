use crate::error::problem_response;
use axum::body::Body;
use axum::http::{HeaderValue, Request, header};
use axum::response::Response;
use futures::FutureExt;
use futures::future::BoxFuture;
use std::panic::AssertUnwindSafe;
use std::task::{Context as TaskContext, Poll};
use tars_core::ProblemDetails;
use tower::{Layer, Service};

/// What [`TarsHttpLayer`] adds to error bodies.
#[derive(Debug, Clone, Copy, Default)]
pub struct TarsHttpOptions {
    /// Put the request's trace id in error bodies. Off by default, as in .NET and Node.
    pub include_trace_id: bool,
}

/// The tower layer every Tars axum app puts outermost:
///
/// - runs the request in its [`tars_context::Context`] (from `X-Correlation-ID` and `traceparent`) and echoes
///   `X-Correlation-ID` on the response;
/// - fills `instance` (and `traceId` when configured) in Problem Details answers;
/// - turns the errors the framework answers by itself (no route, 405, an extractor's plain-text rejection) into
///   Problem Details with the code of their status;
/// - answers a panic as a 500 `Tars.InternalServerError`.
#[derive(Debug, Clone, Copy, Default)]
pub struct TarsHttpLayer {
    options: TarsHttpOptions,
}

impl TarsHttpLayer {
    pub fn new(options: TarsHttpOptions) -> Self {
        Self { options }
    }
}

impl<S> Layer<S> for TarsHttpLayer {
    type Service = TarsHttpService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        TarsHttpService {
            inner,
            options: self.options,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TarsHttpService<S> {
    inner: S,
    options: TarsHttpOptions,
}

impl<S> Service<Request<Body>> for TarsHttpService<S>
where
    S: Service<Request<Body>, Response = Response> + Clone + Send + 'static,
    S::Future: Send + 'static,
{
    type Response = Response;
    type Error = S::Error;
    type Future = BoxFuture<'static, Result<Response, S::Error>>;

    fn poll_ready(&mut self, cx: &mut TaskContext<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: Request<Body>) -> Self::Future {
        let headers = request.headers();
        let context =
            tars_context::from_headers(|name| headers.get(name).and_then(|v| v.to_str().ok()));
        let path = request.uri().path().to_owned();
        let options = self.options;
        // The clone that was polled ready runs this request (tower's usual swap).
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        Box::pin(tars_context::scope(context.clone(), async move {
            let response = match AssertUnwindSafe(inner.call(request)).catch_unwind().await {
                Ok(result) => result?,
                Err(_) => problem_response(ProblemDetails::for_status(500, None)),
            };
            let mut response = finish(
                response,
                &path,
                context
                    .trace_id
                    .as_deref()
                    .filter(|_| options.include_trace_id),
            );
            if let Ok(value) = HeaderValue::from_str(&context.correlation_id) {
                response
                    .headers_mut()
                    .insert(tars_context::CORRELATION_HEADER, value);
            }
            Ok(response)
        }))
    }
}

/// Fills or builds the Problem Details body of an error response.
fn finish(response: Response, path: &str, trace_id: Option<&str>) -> Response {
    let status = response.status().as_u16();
    if status < 400 {
        return response;
    }
    let mut problem = match response.extensions().get::<ProblemDetails>() {
        Some(problem) => problem.clone(),
        None => {
            let content_type = response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            // A body the application wrote itself (JSON, problem+json) stays; axum's plain-text rejections don't.
            if !content_type.is_empty() && !content_type.starts_with("text/plain") {
                return response;
            }
            ProblemDetails::for_status(status, None)
        }
    };
    problem.instance.get_or_insert_with(|| path.to_owned());
    if let Some(trace_id) = trace_id {
        problem.trace_id.get_or_insert_with(|| trace_id.to_owned());
    }
    let (mut parts, _) = response.into_parts();
    let rebuilt = problem_response(problem);
    parts.headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(ProblemDetails::CONTENT_TYPE),
    );
    parts.headers.remove(header::CONTENT_LENGTH);
    Response::from_parts(parts, rebuilt.into_body())
}
