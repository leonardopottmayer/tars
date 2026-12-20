//! Rate limits as spec/headers.md says ("Rate limits"): a policy is `q` requests per fixed window of `w` seconds,
//! aligned on the clock; callers count in `<tenant>:user:<subject>` or `<tenant>:ip:<address>`; the counter
//! `ratelimit:<policy>:<partition>:<windowStart>` lives in tars-caching, shared with .NET and Node. Every answer of a
//! limited endpoint carries `RateLimit-Policy` and `RateLimit`; the request past the quota is 429 `Tars.RateLimited`
//! with `Retry-After`. When the cache fails the request goes through without the fields.

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{HeaderValue, Request};
use axum::response::Response;
use futures::future::BoxFuture;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::task::{Context, Poll};
use std::time::Duration;
use tars_caching::Cache;
use tars_core::{ErrorType, ProblemDetails, TarsError, codes};
use tower::{Layer, Service};

/// Whether a policy name is accepted: lowercase letters, digits and hyphens, starting with a letter.
pub fn is_policy_name(name: &str) -> bool {
    name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The window of `now_ms` (Unix milliseconds): its start in Unix seconds and the whole seconds left, rounded up.
pub fn window(now_ms: u64, window_seconds: u64) -> (u64, u64) {
    let start = now_ms / 1000 / window_seconds * window_seconds;
    let end_ms = (start + window_seconds) * 1000;
    (start, (end_ms - now_ms).div_ceil(1000))
}

/// The default partition: `<tenant>:user:<subject>`, else `<tenant>:ip:<address>`, `-` for what's missing.
pub fn partition(tenant: Option<&str>, subject: Option<&str>, ip: Option<&str>) -> String {
    let tenant = tenant.unwrap_or("-");
    match subject {
        Some(subject) => format!("{tenant}:user:{subject}"),
        None => format!("{tenant}:ip:{}", ip.unwrap_or("-")),
    }
}

/// The cache key of a counter (before the cache's own prefix).
pub fn counter_key(policy: &str, partition: &str, window_start: u64) -> String {
    format!("ratelimit:{policy}:{partition}:{window_start}")
}

/// A named quota per window.
#[derive(Debug, Clone)]
pub struct Policy {
    pub name: String,
    pub quota: u64,
    pub window_seconds: u64,
}

impl Policy {
    /// Panics on an invalid name or a zero quota or window: a policy is fixed at startup (fail fast).
    pub fn new(name: impl Into<String>, quota: u64, window_seconds: u64) -> Self {
        let name = name.into();
        assert!(
            is_policy_name(&name),
            "invalid rate limit policy name '{name}'"
        );
        assert!(
            quota > 0 && window_seconds > 0,
            "a rate limit policy needs a positive quota and window"
        );
        Self {
            name,
            quota,
            window_seconds,
        }
    }

    /// The fields of an answer for the `count`-th request of its window at `now_ms`.
    pub fn fields(&self, count: u64, now_ms: u64) -> Fields {
        let (_, reset) = window(now_ms, self.window_seconds);
        Fields {
            policy: format!(
                "\"{}\";q={};w={}",
                self.name, self.quota, self.window_seconds
            ),
            limit: format!(
                "\"{}\";a={};w={reset}",
                self.name,
                self.quota.saturating_sub(count)
            ),
            limited: count > self.quota,
            retry_after: reset,
        }
    }
}

/// `RateLimit-Policy`, `RateLimit`, whether the request is refused and its `Retry-After`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fields {
    pub policy: String,
    pub limit: String,
    pub limited: bool,
    pub retry_after: u64,
}

/// Applies a policy to the routes it wraps (`route_layer`). Inside the user context and tenant layers; the client
/// address comes from `ConnectInfo<SocketAddr>` (serve with `into_make_service_with_connect_info`).
#[derive(Clone)]
pub struct RateLimitLayer {
    cache: Cache,
    policy: Policy,
}

impl RateLimitLayer {
    pub fn new(cache: Cache, policy: Policy) -> Self {
        Self { cache, policy }
    }
}

impl<S> Layer<S> for RateLimitLayer {
    type Service = RateLimitService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        RateLimitService {
            inner,
            layer: self.clone(),
        }
    }
}

#[derive(Clone)]
pub struct RateLimitService<S> {
    inner: S,
    layer: RateLimitLayer,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

impl<S> Service<Request<Body>> for RateLimitService<S>
where
    S: Service<Request<Body>, Response = Response, Error = Infallible> + Clone + Send + 'static,
    S::Future: Send + 'static,
{
    type Response = Response;
    type Error = Infallible;
    type Future = BoxFuture<'static, Result<Response, Infallible>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: Request<Body>) -> Self::Future {
        let subject = request
            .extensions()
            .get::<tars_user_context::User>()
            .map(|u| u.id.clone());
        let tenant = request
            .extensions()
            .get::<tars_multitenancy::CurrentTenant>()
            .map(|t| t.0.clone());
        let ip = request
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0.ip().to_string());
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let RateLimitLayer { cache, policy } = self.layer.clone();
        Box::pin(async move {
            let now = now_ms();
            let (start, reset) = window(now, policy.window_seconds);
            let key = counter_key(
                &policy.name,
                &partition(tenant.as_deref(), subject.as_deref(), ip.as_deref()),
                start,
            );
            let count = match cache
                .increment(&key, Some(Duration::from_secs(reset.max(1))))
                .await
            {
                Ok(count) => count.max(0) as u64,
                Err(error) => {
                    eprintln!("tars-rate-limit: counter unavailable, request not limited: {error}");
                    return inner.call(request).await;
                }
            };
            let fields = policy.fields(count, now);
            let mut response = if fields.limited {
                let mut problem = ProblemDetails::from_error(
                    &TarsError::new(
                        ErrorType::Business,
                        codes::RATE_LIMITED,
                        "Too many requests.",
                    ),
                    None,
                );
                problem.status = 429;
                problem.title = tars_core::reason_phrase(429).into();
                let mut r = tars_http::problem_response(problem);
                r.headers_mut()
                    .insert("retry-after", HeaderValue::from(fields.retry_after));
                r
            } else {
                inner.call(request).await?
            };
            let headers = response.headers_mut();
            headers.insert(
                "ratelimit-policy",
                HeaderValue::from_str(&fields.policy).unwrap(),
            );
            headers.insert("ratelimit", HeaderValue::from_str(&fields.limit).unwrap());
            Ok(response)
        })
    }
}
