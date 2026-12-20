//! The request context (spec/headers.md, "Tracing and correlation"), carried on a tokio task-local through every
//! `.await` of a request without being passed by hand. HTTP, gRPC and messaging crates start it; anything below reads
//! it with [`current`].

use std::future::Future;
use std::sync::OnceLock;

/// The header that ties logs together across services.
pub const CORRELATION_HEADER: &str = "x-correlation-id";
/// W3C Trace Context.
pub const TRACEPARENT_HEADER: &str = "traceparent";

/// What a request carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    /// From `X-Correlation-ID`, else the trace id, else a new id.
    pub correlation_id: String,
    /// The W3C trace id from `traceparent`, else the one tracing started here.
    pub trace_id: Option<String>,
}

tokio::task_local! {
    static CONTEXT: Context;
}

static TRACE_ID_SOURCE: OnceLock<fn() -> Option<String>> = OnceLock::new();

/// Lets tars-observability give the current trace id to requests without `traceparent`, without this crate
/// depending on it. Set once at startup; later calls are ignored.
pub fn set_trace_id_source(source: fn() -> Option<String>) {
    let _ = TRACE_ID_SOURCE.set(source);
}

/// Runs `future` with `context` as the current context.
pub async fn scope<F: Future>(context: Context, future: F) -> F::Output {
    CONTEXT.scope(context, future).await
}

/// The context of the running request, or `None` outside one.
pub fn current() -> Option<Context> {
    CONTEXT.try_with(Clone::clone).ok()
}

/// The correlation id of the running request, if any.
pub fn correlation_id() -> Option<String> {
    CONTEXT.try_with(|c| c.correlation_id.clone()).ok()
}

/// The trace id of a `traceparent` value (`version-traceid-parentid-flags`); `None` when malformed or all zeros.
pub fn trace_id_of(traceparent: &str) -> Option<String> {
    let parts: Vec<&str> = traceparent.trim().split('-').collect();
    let hex = |s: &str, len: usize| {
        s.len() == len
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    let valid = parts.len() == 4
        && hex(parts[0], 2)
        && hex(parts[1], 32)
        && hex(parts[2], 16)
        && hex(parts[3], 2);
    (valid && parts[1].bytes().any(|b| b != b'0')).then(|| parts[1].to_owned())
}

/// The context of a request, from its headers: correlation id, else trace id, else a new id.
pub fn from_headers<'a>(header: impl Fn(&str) -> Option<&'a str>) -> Context {
    let trace_id = header(TRACEPARENT_HEADER)
        .and_then(trace_id_of)
        .or_else(|| TRACE_ID_SOURCE.get().and_then(|f| f()));
    let correlation_id = header(CORRELATION_HEADER)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| trace_id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    Context {
        correlation_id,
        trace_id,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_headers_in_order() {
        let tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
        let c = from_headers(|n| (n == TRACEPARENT_HEADER).then_some(tp));
        assert_eq!(c.correlation_id, "4bf92f3577b34da6a3ce929d0e0e4736");
        let c = from_headers(|n| match n {
            CORRELATION_HEADER => Some(" corr-1 "),
            _ => Some(tp),
        });
        assert_eq!(
            (c.correlation_id.as_str(), c.trace_id.as_deref()),
            ("corr-1", Some("4bf92f3577b34da6a3ce929d0e0e4736"))
        );
        assert_eq!(
            trace_id_of("00-00000000000000000000000000000000-00f067aa0ba902b7-01"),
            None
        );
        assert_eq!(from_headers(|_| None).correlation_id.len(), 36);
    }

    #[tokio::test]
    async fn flows_through_await() {
        assert!(current().is_none());
        let c = Context {
            correlation_id: "c".into(),
            trace_id: None,
        };
        let got = scope(c.clone(), async {
            tokio::task::yield_now().await;
            correlation_id()
        })
        .await;
        assert_eq!(got.as_deref(), Some("c"));
    }
}
