//! Tars over HTTP with axum (spec/http-responses.md, spec/headers.md):
//!
//! - [`HttpError`]: return `Result<T, HttpError>` from handlers; a [`TarsError`] converts with `?` and is answered as
//!   Problem Details with the status of its type. Any other error converts too, and becomes a 500 that reveals nothing.
//! - [`Json`]: the body extractor, whose failures are 400 Problem Details.
//! - [`TarsHttpLayer`]: the request context (correlation and trace id), `X-Correlation-ID` echoed, and every error the
//!   framework answers by itself (404 with no route, 405, 415, a panic) turned into Problem Details.
//! - [`pagination_headers`] and [`Envelope`].

mod context;
mod error;
pub mod openapi;

pub use context::{TarsHttpLayer, TarsHttpOptions};
pub use error::{HttpError, Json, problem_response};

use axum::http::{HeaderMap, HeaderName, HeaderValue};
use serde::Serialize;

/// The four `X-Pagination-*` headers of a page (spec/http-responses.md, "Pagination"). `page` starts at 1.
pub fn pagination_headers(page: u64, page_size: u64, total_count: u64) -> HeaderMap {
    let total_pages = if page_size == 0 {
        0
    } else {
        total_count.div_ceil(page_size)
    };
    let mut headers = HeaderMap::new();
    for (name, value) in [
        ("x-pagination-page", page),
        ("x-pagination-pagesize", page_size),
        ("x-pagination-totalcount", total_count),
        ("x-pagination-totalpages", total_pages),
    ] {
        headers.insert(HeaderName::from_static(name), HeaderValue::from(value));
    }
    headers
}

/// The optional success envelope, the same as .NET and Node: `{ "success": true, "data": ..., "traceId": ... }`.
/// Errors are never wrapped. Not the default (spec/http-responses.md, "Success").
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope<T> {
    pub success: bool,
    pub data: T,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trace_id: Option<String>,
}

impl<T> Envelope<T> {
    pub fn new(data: T) -> Self {
        Self {
            success: true,
            data,
            trace_id: None,
        }
    }

    /// With the trace id of the current request, when there is one.
    pub fn traced(data: T) -> Self {
        Self {
            success: true,
            data,
            trace_id: tars_context::current().and_then(|c| c.trace_id),
        }
    }
}

impl<T: Serialize> axum::response::IntoResponse for Envelope<T> {
    fn into_response(self) -> axum::response::Response {
        axum::Json(self).into_response()
    }
}
