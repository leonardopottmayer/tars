//! `Idempotency-Key` as spec/headers.md says ("Idempotency"): the key is scoped to the caller
//! (`idempotency:<tenant>:<subject>:<key>`), the request is fingerprinted (`SHA-256` of `METHOD\ntarget\n` + body),
//! claimed atomically while it runs, and its `2xx`/`4xx` answer is kept for replay with `Idempotent-Replayed: true`.

use axum::body::{Body, Bytes};
use axum::http::{HeaderValue, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::convert::Infallible;
use std::task::{Context, Poll};
use std::time::Duration;
use tars_caching::Cache;
use tars_core::{ErrorType, TarsError, codes};
use tars_http::HttpError;
use tower::{Layer, Service};

pub const IDEMPOTENCY_HEADER: &str = "idempotency-key";
pub const REPLAYED_HEADER: &str = "idempotent-replayed";

/// The key of a raw header: quotes of a structured-field string optional, surrounding spaces dropped, 1 to 255
/// characters; else `Tars.IdempotencyKeyInvalid`.
pub fn parse_key(header: &str) -> Result<String, TarsError> {
    let trimmed = header.trim();
    let key = trimmed
        .strip_prefix('"')
        .and_then(|k| k.strip_suffix('"'))
        .unwrap_or(trimmed);
    if key.is_empty() || key.chars().count() > 255 {
        return Err(TarsError::new(
            ErrorType::Validation,
            codes::IDEMPOTENCY_KEY_INVALID,
            "The Idempotency-Key header is empty or longer than 255 characters.",
        ));
    }
    Ok(key.to_owned())
}

/// The lowercase hex SHA-256 of `METHOD\ntarget\n` followed by the body bytes.
pub fn fingerprint(method: &str, target: &str, body: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(format!("{method}\n{target}\n").as_bytes());
    hash.update(body);
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// The cache key of a caller's key (before the cache's own prefix).
pub fn storage_key(tenant: Option<&str>, subject: Option<&str>, key: &str) -> String {
    format!(
        "idempotency:{}:{}:{key}",
        tenant.unwrap_or("-"),
        subject.unwrap_or("-")
    )
}

/// Whether an answer with this status is kept for replay: `2xx` and `4xx` except `429`.
pub fn is_kept(status: u16) -> bool {
    (200..300).contains(&status) || ((400..500).contains(&status) && status != 429)
}

/// What the store holds for a key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    InProgress,
    Completed,
}

/// What the server does with a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// No key: run as usual.
    RunWithout,
    /// Claim the key, run, keep the answer.
    Run,
    Replay,
    Refuse(TarsError),
}

/// The decision of spec/headers.md: header absent or not, what is stored and whether its fingerprint is this request's.
pub fn decide(required: bool, header: Option<&str>, stored: Option<(State, bool)>) -> Outcome {
    let Some(header) = header else {
        return if required {
            Outcome::Refuse(TarsError::new(
                ErrorType::Validation,
                codes::IDEMPOTENCY_KEY_MISSING,
                "This endpoint requires an Idempotency-Key header.",
            ))
        } else {
            Outcome::RunWithout
        };
    };
    if let Err(error) = parse_key(header) {
        return Outcome::Refuse(error);
    }
    match stored {
        None => Outcome::Run,
        Some((_, false)) => Outcome::Refuse(TarsError::new(
            ErrorType::Business,
            codes::IDEMPOTENCY_KEY_REUSED,
            "The Idempotency-Key was used for another request.",
        )),
        Some((State::InProgress, true)) => Outcome::Refuse(TarsError::new(
            ErrorType::Conflict,
            codes::IDEMPOTENCY_IN_PROGRESS,
            "A request with this Idempotency-Key is in progress.",
        )),
        Some((State::Completed, true)) => Outcome::Replay,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    state: State,
    fingerprint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    content_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    location: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    body: Option<String>,
}

/// Idempotency on the routes it wraps (`route_layer`), inside the user context and tenant layers.
#[derive(Clone)]
pub struct IdempotencyLayer {
    cache: Cache,
    required: bool,
    claim_ttl: Duration,
    keep_for: Duration,
}

impl IdempotencyLayer {
    /// Optional key, claims expire after 1 minute, answers are kept 24 hours.
    pub fn new(cache: Cache) -> Self {
        Self {
            cache,
            required: false,
            claim_ttl: Duration::from_secs(60),
            keep_for: Duration::from_secs(24 * 3600),
        }
    }
    /// The key is required: a request without it is 400 `Tars.IdempotencyKeyMissing`.
    pub fn required(mut self) -> Self {
        self.required = true;
        self
    }
    pub fn claim_ttl(mut self, ttl: Duration) -> Self {
        self.claim_ttl = ttl;
        self
    }
    pub fn keep_for(mut self, ttl: Duration) -> Self {
        self.keep_for = ttl;
        self
    }
}

impl<S> Layer<S> for IdempotencyLayer {
    type Service = IdempotencyService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        IdempotencyService {
            inner,
            layer: self.clone(),
        }
    }
}

#[derive(Clone)]
pub struct IdempotencyService<S> {
    inner: S,
    layer: IdempotencyLayer,
}

const MAX_BODY: usize = 16 * 1024 * 1024;

fn refuse(error: TarsError) -> Response {
    HttpError::from(error).into_response()
}

fn replay(record: &Record) -> Response {
    let body = record
        .body
        .as_deref()
        .and_then(|b| STANDARD.decode(b).ok())
        .unwrap_or_default();
    let mut response = (
        StatusCode::from_u16(record.status.unwrap_or(200)).unwrap_or(StatusCode::OK),
        body,
    )
        .into_response();
    let headers = response.headers_mut();
    headers.remove(header::CONTENT_TYPE);
    for (name, value) in [
        (header::CONTENT_TYPE, &record.content_type),
        (header::LOCATION, &record.location),
    ] {
        if let Some(value) = value.as_deref().and_then(|v| HeaderValue::from_str(v).ok()) {
            headers.insert(name, value);
        }
    }
    headers.insert(REPLAYED_HEADER, HeaderValue::from_static("true"));
    response
}

impl<S> Service<Request<Body>> for IdempotencyService<S>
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
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let layer = self.layer.clone();
        Box::pin(async move {
            let header = request
                .headers()
                .get(IDEMPOTENCY_HEADER)
                .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned());
            let key = match decide(layer.required, header.as_deref(), None) {
                Outcome::RunWithout => return inner.call(request).await,
                Outcome::Refuse(error) => return Ok(refuse(error)),
                _ => parse_key(header.as_deref().unwrap_or_default()).expect("checked by decide"),
            };
            let subject = request
                .extensions()
                .get::<tars_user_context::User>()
                .map(|u| u.id.clone());
            let tenant = request
                .extensions()
                .get::<tars_multitenancy::CurrentTenant>()
                .map(|t| t.0.clone());
            let cache_key = storage_key(tenant.as_deref(), subject.as_deref(), &key);
            let (parts, body) = request.into_parts();
            let Ok(bytes) = axum::body::to_bytes(body, MAX_BODY).await else {
                return Ok(refuse(
                    TarsError::of(ErrorType::Validation)
                        .with_detail("The request body is too large."),
                ));
            };
            let target = parts.uri.path_and_query().map_or("/", |p| p.as_str());
            let print = fingerprint(parts.method.as_str(), target, &bytes);
            let claim = Record {
                state: State::InProgress,
                fingerprint: print.clone(),
                status: None,
                content_type: None,
                location: None,
                body: None,
            };

            let claimed = match layer
                .cache
                .set_if_absent(&cache_key, &claim, Some(layer.claim_ttl))
                .await
            {
                Ok(claimed) => claimed,
                Err(error) => return Ok(HttpError::internal(error).into_response()),
            };
            if !claimed {
                let stored = layer.cache.get::<Record>(&cache_key).await.ok().flatten();
                return Ok(
                    match (
                        decide(
                            layer.required,
                            header.as_deref(),
                            stored.as_ref().map(|r| (r.state, r.fingerprint == print)),
                        ),
                        stored,
                    ) {
                        (Outcome::Replay, Some(record)) => replay(&record),
                        (Outcome::Refuse(error), _) => refuse(error),
                        // The claim expired between the two reads: ask the client to retry.
                        _ => refuse(TarsError::new(
                            ErrorType::Conflict,
                            codes::IDEMPOTENCY_IN_PROGRESS,
                            "A request with this Idempotency-Key is in progress.",
                        )),
                    },
                );
            }

            let response = inner
                .call(Request::from_parts(parts, Body::from(bytes)))
                .await?;
            let status = response.status().as_u16();
            if !is_kept(status) {
                let _ = layer.cache.delete(&cache_key).await;
                return Ok(response);
            }
            let (parts, body) = response.into_parts();
            let bytes: Bytes = axum::body::to_bytes(body, MAX_BODY)
                .await
                .unwrap_or_default();
            let text = |name| {
                parts
                    .headers
                    .get(name)
                    .and_then(|v: &HeaderValue| v.to_str().ok())
                    .map(str::to_owned)
            };
            let record = Record {
                state: State::Completed,
                fingerprint: print,
                status: Some(status),
                content_type: text(header::CONTENT_TYPE),
                location: text(header::LOCATION),
                body: Some(STANDARD.encode(&bytes)),
            };
            if let Err(error) = layer
                .cache
                .set(&cache_key, &record, Some(layer.keep_for))
                .await
            {
                eprintln!("tars-idempotency: the answer could not be kept: {error}");
            }
            Ok(Response::from_parts(parts, Body::from(bytes)))
        })
    }
}
