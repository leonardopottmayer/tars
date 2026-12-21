//! tonic over the Tars gRPC contract (spec/grpc.md).
//!
//! - [`status_of`] answers a [`TarsError`] with its gRPC code, message and `grpc-status-details-bin`;
//!   [`tars_error_of`] reads one back on the client.
//! - [`TarsGrpcLayer`] (`Server::builder().layer(...)`) runs each call with the correlation id, user and tenant of its
//!   metadata as the current ones, refusing a bad token or a tenant mismatch before the method runs.
//! - [`TarsClientInterceptor`] sends the current correlation id and tenant (and a token, when given) on every call.

use futures::future::{BoxFuture, Either};
use http::{HeaderMap, Request, Response};
use std::task::{Context, Poll};
use tars_authorization::Authorizer;
use tars_core::{ErrorType, TarsError, codes};
use tars_identity::{TokenError, TokenVerifier};
use tars_multitenancy::{TENANT_HEADER, TenantOptions, TenantSources, resolve};
use tars_user_context::{User, bearer_token};
use tonic::Status;
use tonic::metadata::MetadataValue;
use tonic::service::Interceptor;
use tower::{Layer, Service};

/// The status a server answers for a Tars error (spec/grpc.md, "Errors").
pub fn status_of(error: &TarsError) -> Status {
    let status = tars_grpc::to_grpc_status_of(error);
    Status::with_details(status.code.into(), status.message, status.details.into())
}

/// An unexpected failure: logged to stderr, answered as `INTERNAL` without its details.
pub fn unexpected(error: impl std::fmt::Display) -> Status {
    eprintln!("tars-grpc: unhandled error: {error}");
    status_of(&TarsError::of(ErrorType::Unexpected))
}

/// The Tars error of a failed call, as a client reads it (spec/grpc.md, "Reading a failure").
pub fn tars_error_of(status: &Status) -> TarsError {
    let details = Some(status.details()).filter(|d| !d.is_empty());
    tars_grpc::from_grpc_status(status.code() as i32, status.message(), details)
}

/// The user of the call; `UNAUTHENTICATED` (`Tars.Unauthorized`) without one.
pub fn require_user() -> Result<User, Status> {
    tars_user_context::current_user().ok_or_else(|| {
        status_of(&TarsError::of(ErrorType::Unauthorized).with_code(codes::UNAUTHORIZED))
    })
}

/// Checks a method's permission: `UNAUTHENTICATED` without a user, `PERMISSION_DENIED` without the grant.
pub async fn require_permission(authorizer: &Authorizer, key: &str) -> Result<(), Status> {
    let user = require_user()?;
    authorizer
        .require(&user.id, key)
        .await
        .map_err(|e| status_of(&e))
}

/// Authenticates (with a verifier) and resolves the tenant (with tenant options) of each call. Without either, it
/// only sets the correlation id.
#[derive(Clone, Default)]
pub struct TarsGrpcLayer {
    verifier: Option<TokenVerifier>,
    tenants: Option<TenantOptions>,
}

impl TarsGrpcLayer {
    pub fn new() -> Self {
        Self::default()
    }
    /// Verifies `authorization: Bearer <token>`; a call without one is anonymous.
    pub fn verifier(mut self, verifier: TokenVerifier) -> Self {
        self.verifier = Some(verifier);
        self
    }
    /// Resolves the tenant from `x-tenant-key` and the token's `tenant_key`.
    pub fn tenants(mut self, options: TenantOptions) -> Self {
        self.tenants = Some(options);
        self
    }
}

impl<S> Layer<S> for TarsGrpcLayer {
    type Service = TarsGrpcService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        TarsGrpcService {
            inner,
            layer: self.clone(),
        }
    }
}

#[derive(Clone)]
pub struct TarsGrpcService<S> {
    inner: S,
    layer: TarsGrpcLayer,
}

fn unauthenticated() -> Status {
    status_of(&TarsError::of(ErrorType::Unauthorized).with_code(codes::UNAUTHORIZED))
}

async fn user_of(
    verifier: Option<&TokenVerifier>,
    headers: &HeaderMap,
) -> Result<Option<User>, Status> {
    let Some(verifier) = verifier else {
        return Ok(None);
    };
    let Some(token) = bearer_token(headers, None).map_err(|_| unauthenticated())? else {
        return Ok(None);
    };
    match verifier.verify(&token).await {
        Ok(claims) => Ok(Some(User::from_claims(claims))),
        Err(TokenError::KeysUnavailable(reason)) => Err(unexpected(reason)),
        Err(_) => Err(unauthenticated()),
    }
}

impl<S, ReqBody, ResBody> Service<Request<ReqBody>> for TarsGrpcService<S>
where
    S: Service<Request<ReqBody>, Response = Response<ResBody>> + Clone + Send + 'static,
    S::Future: Send + 'static,
    S::Error: Send + 'static,
    ReqBody: Send + 'static,
    ResBody: Default + Send + 'static,
{
    type Response = Response<ResBody>;
    type Error = S::Error;
    type Future = BoxFuture<'static, Result<Self::Response, Self::Error>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    // ponytail: the scopes cover the method's future; a server-streaming method's items produced after it returns
    // run outside them. Capture what a stream needs before returning it.
    fn call(&mut self, request: Request<ReqBody>) -> Self::Future {
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let layer = self.layer.clone();
        Box::pin(async move {
            let headers = request.headers().clone();
            let context =
                tars_context::from_headers(|name| headers.get(name).and_then(|v| v.to_str().ok()));
            let user = match user_of(layer.verifier.as_ref(), &headers).await {
                Ok(user) => user,
                Err(status) => return Ok(status.into_http()),
            };
            let tenant = match &layer.tenants {
                None => None,
                Some(options) => {
                    let sources = TenantSources {
                        claim: user.as_ref().and_then(|u| u.tenant_key.as_deref()),
                        header: headers.get(TENANT_HEADER).and_then(|v| v.to_str().ok()),
                        host: None,
                    };
                    match resolve(&sources, options) {
                        Ok(tenant) => tenant,
                        Err(error) => return Ok(status_of(&error).into_http()),
                    }
                }
            };
            let call = inner.call(request);
            let call = match tenant {
                Some(t) => Either::Left(tars_multitenancy::scope(t, call)),
                None => Either::Right(call),
            };
            let call = match user {
                Some(u) => Either::Left(tars_user_context::scope(u, call)),
                None => Either::Right(call),
            };
            tars_context::scope(context, call).await
        })
    }
}

/// Sends the current correlation id and tenant on every call, and `authorization: Bearer <token>` when given:
/// `OrdersClient::with_interceptor(channel, TarsClientInterceptor::default())`.
#[derive(Debug, Clone, Default)]
pub struct TarsClientInterceptor {
    token: Option<String>,
}

impl TarsClientInterceptor {
    pub fn with_token(token: impl Into<String>) -> Self {
        Self {
            token: Some(token.into()),
        }
    }
}

impl Interceptor for TarsClientInterceptor {
    fn call(&mut self, mut request: tonic::Request<()>) -> Result<tonic::Request<()>, Status> {
        let metadata = request.metadata_mut();
        let correlation =
            tars_context::correlation_id().and_then(|id| MetadataValue::try_from(id).ok());
        if let Some(value) = correlation {
            metadata.insert("x-correlation-id", value);
        }
        if let Some(value) =
            tars_multitenancy::current_tenant().and_then(|t| MetadataValue::try_from(t).ok())
        {
            metadata.insert("x-tenant-key", value);
        }
        if let Some(value) = self
            .token
            .as_ref()
            .and_then(|t| MetadataValue::try_from(format!("Bearer {t}")).ok())
        {
            metadata.insert("authorization", value);
        }
        Ok(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tars_core::FieldError;

    #[test]
    fn statuses_round_trip() {
        let error = TarsError::validation(vec![FieldError::new("#/id", "Id is required.")])
            .with_code("Orders.Invalid");
        let status = status_of(&error);
        assert_eq!(status.code(), tonic::Code::InvalidArgument);
        let back = tars_error_of(&status);
        assert_eq!((back.code(), back.errors.len()), ("Orders.Invalid", 1));

        let hidden = unexpected("a secret");
        assert_eq!(hidden.code(), tonic::Code::Internal);
        assert!(!hidden.message().contains("secret"));
        assert_eq!(
            tars_error_of(&Status::not_found("gone")).code(),
            codes::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn interceptor_sends_context_and_tenant() {
        let context = tars_context::from_headers(|n| (n == "x-correlation-id").then_some("corr-1"));
        let request = tars_context::scope(
            context,
            tars_multitenancy::scope("acme".into(), async {
                TarsClientInterceptor::with_token("t")
                    .call(tonic::Request::new(()))
                    .unwrap()
            }),
        )
        .await;
        let m = request.metadata();
        assert_eq!(m.get("x-correlation-id").unwrap(), "corr-1");
        assert_eq!(m.get("x-tenant-key").unwrap(), "acme");
        assert_eq!(m.get("authorization").unwrap(), "Bearer t");
    }
}
