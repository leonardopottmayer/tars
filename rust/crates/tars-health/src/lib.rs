//! Health checks as spec/health.md says: `GET /health/live` runs nothing, `GET /health/ready` runs every check in
//! parallel with a timeout (5 s by default), and both answer `application/health+json` with `Cache-Control: no-store`,
//! `200` for `pass`/`warn` and `503` for `fail`. A failure is logged, never put in the body.

use axum::Router;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures::future::{BoxFuture, join_all};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The status of a check or of the whole answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HealthStatus {
    Pass,
    Warn,
    Fail,
}

impl HealthStatus {
    /// `fail` when any failed, else `warn` when any warned, else `pass`; no checks is `pass`.
    pub fn combine(statuses: impl IntoIterator<Item = HealthStatus>) -> Self {
        statuses.into_iter().max().unwrap_or(Self::Pass)
    }

    /// `503` for `fail`, `200` otherwise.
    pub fn http_status(self) -> u16 {
        if self == Self::Fail { 503 } else { 200 }
    }
}

type CheckError = Box<dyn std::error::Error + Send + Sync>;
type Check = Arc<dyn Fn() -> BoxFuture<'static, Result<HealthStatus, CheckError>> + Send + Sync>;

/// One check's outcome.
#[derive(Debug, Clone, PartialEq)]
pub struct CheckResult {
    pub name: String,
    pub status: HealthStatus,
    pub duration_ms: f64,
}

/// The registered checks. Cheap to clone.
#[derive(Clone)]
pub struct Health {
    checks: Vec<(String, Check)>,
    timeout: Duration,
}

impl Default for Health {
    fn default() -> Self {
        Self {
            checks: Vec::new(),
            timeout: Duration::from_secs(5),
        }
    }
}

impl Health {
    pub fn new() -> Self {
        Self::default()
    }

    /// How long a check may run before it counts as `fail`.
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// Adds a check that passes when `check` returns `Ok` and fails when it returns an error.
    pub fn check<F, Fut, E>(self, name: impl Into<String>, check: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), E>> + Send + 'static,
        E: Into<CheckError>,
    {
        self.check_status(name, move || {
            let future = check();
            async move {
                future
                    .await
                    .map(|()| HealthStatus::Pass)
                    .map_err(Into::into)
            }
        })
    }

    /// Adds a check that answers its own status (`warn` for a degraded dependency).
    pub fn check_status<F, Fut, E>(mut self, name: impl Into<String>, check: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<HealthStatus, E>> + Send + 'static,
        E: Into<CheckError>,
    {
        let check = Arc::new(check);
        self.checks.push((
            name.into(),
            Arc::new(move || {
                let future = check();
                Box::pin(async move { future.await.map_err(Into::into) }) as BoxFuture<'static, _>
            }),
        ));
        self
    }

    /// Runs every check in parallel.
    pub async fn run(&self) -> Vec<CheckResult> {
        join_all(self.checks.iter().map(|(name, check)| async move {
            let started = Instant::now();
            let status = match tokio::time::timeout(self.timeout, check()).await {
                Ok(Ok(status)) => status,
                Ok(Err(error)) => {
                    eprintln!("tars-health: check '{name}' failed: {error}");
                    HealthStatus::Fail
                }
                Err(_) => {
                    eprintln!(
                        "tars-health: check '{name}' timed out after {:?}",
                        self.timeout
                    );
                    HealthStatus::Fail
                }
            };
            CheckResult {
                name: name.clone(),
                status,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            }
        }))
        .await
    }

    /// The router with `/health/live` and `/health/ready`.
    pub fn router<S: Clone + Send + Sync + 'static>(self) -> Router<S> {
        let health = Arc::new(self);
        Router::new()
            .route("/health/live", get(|| async { answer(&[]) }))
            .route(
                "/health/ready",
                get(move || async move { answer(&health.run().await) }),
            )
    }
}

/// The health+json body of these results: `observedValue` in whole milliseconds, halves rounded away from zero.
pub fn body(results: &[CheckResult]) -> Value {
    let checks: serde_json::Map<String, Value> = results
        .iter()
        .map(|r| (r.name.clone(), json!([{ "status": r.status, "observedValue": r.duration_ms.round() as u64, "observedUnit": "ms" }])))
        .collect();
    json!({ "status": HealthStatus::combine(results.iter().map(|r| r.status)), "checks": checks })
}

/// The full answer: status, headers and body.
pub fn answer(results: &[CheckResult]) -> Response {
    let status = HealthStatus::combine(results.iter().map(|r| r.status));
    (
        StatusCode::from_u16(status.http_status()).unwrap(),
        [
            (header::CONTENT_TYPE, "application/health+json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body(results).to_string(),
    )
        .into_response()
}
