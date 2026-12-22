//! Tenant resolution (spec/headers.md, "Tenant"): every enabled source is read (the `tenant_key` claim,
//! `X-Tenant-Key`, the subdomain under the base domain); every one that names a tenant must name the same, else 403
//! `Tars.TenantMismatch` before any handler runs. [`TenantLayer`] puts the tenant on a task-local and in the request;
//! [`CurrentTenant`] rejects a request without one with 400 `Tars.TenantRequired`.

use axum::body::Body;
use axum::extract::{FromRequestParts, OptionalFromRequestParts};
use axum::http::request::Parts;
use axum::http::{Request, header};
use axum::response::{IntoResponse, Response};
use futures::future::BoxFuture;
use std::convert::Infallible;
use std::task::{Context, Poll};
use tars_core::{ErrorType, TarsError, codes};
use tars_http::HttpError;
use tower::{Layer, Service};

/// The header that names the tenant.
pub const TENANT_HEADER: &str = "x-tenant-key";

/// What a request carries, source by source.
#[derive(Debug, Clone, Default)]
pub struct TenantSources<'a> {
    pub claim: Option<&'a str>,
    pub header: Option<&'a str>,
    pub host: Option<&'a str>,
}

/// Which sources are read, and the base domain for the subdomain.
#[derive(Debug, Clone)]
pub struct TenantOptions {
    pub from_claim: bool,
    pub from_header: bool,
    /// `app.example.com`: `acme.app.example.com` is `acme`. `None`: the subdomain is not read.
    pub base_domain: Option<String>,
}

impl Default for TenantOptions {
    fn default() -> Self {
        Self {
            from_claim: true,
            from_header: true,
            base_domain: None,
        }
    }
}

/// The one label in front of the base domain, compared in lowercase and without the port.
pub fn subdomain(host: &str, base_domain: &str) -> Option<String> {
    let host = host
        .rsplit_once(':')
        .filter(|(_, port)| port.bytes().all(|b| b.is_ascii_digit()))
        .map_or(host, |(h, _)| h)
        .to_ascii_lowercase();
    let label = host.strip_suffix(&format!(".{}", base_domain.to_ascii_lowercase()))?;
    (!label.is_empty() && !label.contains('.')).then(|| label.to_owned())
}

/// The tenant of a request, `None` when no source names one, or `Tars.TenantMismatch`.
pub fn resolve(
    sources: &TenantSources<'_>,
    options: &TenantOptions,
) -> Result<Option<String>, TarsError> {
    let named = [
        sources
            .claim
            .filter(|_| options.from_claim)
            .map(str::to_owned),
        sources
            .header
            .filter(|_| options.from_header)
            .map(|h| h.trim().to_owned()),
        options
            .base_domain
            .as_deref()
            .and_then(|base| sources.host.and_then(|h| subdomain(h, base))),
    ];
    let mut tenant: Option<String> = None;
    for candidate in named.into_iter().flatten().filter(|t| !t.is_empty()) {
        match &tenant {
            Some(t) if *t != candidate => {
                return Err(TarsError::new(
                    ErrorType::Forbidden,
                    codes::TENANT_MISMATCH,
                    "The request names more than one tenant.",
                ));
            }
            _ => tenant = Some(candidate),
        }
    }
    Ok(tenant)
}

tokio::task_local! {
    static TENANT: String;
}

/// The tenant of the running request.
pub fn current_tenant() -> Option<String> {
    TENANT.try_with(Clone::clone).ok()
}

/// Runs `future` for `tenant` (background work per tenant).
pub async fn scope<F: Future>(tenant: String, future: F) -> F::Output {
    TENANT.scope(tenant, future).await
}

/// Resolves the tenant of each request. Put it inside the user context layer, so the claim is known.
#[derive(Debug, Clone, Default)]
pub struct TenantLayer {
    options: TenantOptions,
}

impl TenantLayer {
    pub fn new(options: TenantOptions) -> Self {
        Self { options }
    }
}

impl<S> Layer<S> for TenantLayer {
    type Service = TenantService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        TenantService {
            inner,
            options: self.options.clone(),
        }
    }
}

#[derive(Clone)]
pub struct TenantService<S> {
    inner: S,
    options: TenantOptions,
}

/// The tenant of a request, as an extension.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CurrentTenant(pub String);

impl<S> Service<Request<Body>> for TenantService<S>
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

    fn call(&mut self, mut request: Request<Body>) -> Self::Future {
        let user = request
            .extensions()
            .get::<tars_user_context::User>()
            .cloned();
        let headers = request.headers();
        let host = headers
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
            .or_else(|| request.uri().host().map(Into::into));
        let sources = TenantSources {
            claim: user.as_ref().and_then(|u| u.tenant_key.as_deref()),
            header: headers.get(TENANT_HEADER).and_then(|v| v.to_str().ok()),
            host: host.as_deref(),
        };
        let resolved = resolve(&sources, &self.options);
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        Box::pin(async move {
            match resolved {
                Err(error) => Ok(HttpError::from(error).into_response()),
                Ok(None) => inner.call(request).await,
                Ok(Some(tenant)) => {
                    request
                        .extensions_mut()
                        .insert(CurrentTenant(tenant.clone()));
                    scope(tenant, inner.call(request)).await
                }
            }
        })
    }
}

impl<S: Send + Sync> FromRequestParts<S> for CurrentTenant {
    type Rejection = HttpError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, HttpError> {
        parts
            .extensions
            .get::<CurrentTenant>()
            .cloned()
            .ok_or_else(|| {
                TarsError::new(
                    ErrorType::Validation,
                    codes::TENANT_REQUIRED,
                    "The request names no tenant.",
                )
                .into()
            })
    }
}

impl<S: Send + Sync> OptionalFromRequestParts<S> for CurrentTenant {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Option<Self>, Infallible> {
        Ok(parts.extensions.get::<CurrentTenant>().cloned())
    }
}
