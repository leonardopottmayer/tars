//! The user a request acts for, from `Authorization: Bearer <token>` (or a cookie), verified with tars-identity's
//! [`TokenVerifier`]. [`UserContextLayer`] puts it on a tokio task-local and in the request; handlers take
//! [`CurrentUser`] (401 when anonymous) or `Option<CurrentUser>`. A token that is sent and refused is a 401 with
//! `WWW-Authenticate: Bearer error="invalid_token"`, before any handler runs.

use axum::body::Body;
use axum::extract::{FromRequestParts, OptionalFromRequestParts};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Request, header};
use axum::response::{IntoResponse, Response};
use futures::future::BoxFuture;
use std::convert::Infallible;
use std::sync::Arc;
use std::task::{Context, Poll};
use tars_core::{ProblemDetails, TarsError};
use tars_http::{HttpError, problem_response};
use tars_identity::{Claims, RevocationStore, TokenError, TokenVerifier};
use tower::{Layer, Service};

/// The user of a request.
#[derive(Debug, Clone, PartialEq)]
pub struct User {
    /// `sub`: the key for permissions.
    pub id: String,
    /// `client_id`.
    pub client_id: String,
    /// `tenant_key`, in multitenant applications.
    pub tenant_key: Option<String>,
    /// `scope`, split.
    pub scopes: Vec<String>,
    /// Every claim, the application's own included.
    pub claims: Claims,
}

impl User {
    pub fn from_claims(claims: Claims) -> Self {
        Self {
            id: claims.subject().to_owned(),
            client_id: claims.client_id().to_owned(),
            tenant_key: claims.tenant_key().map(Into::into),
            scopes: claims.scopes().into_iter().map(Into::into).collect(),
            claims,
        }
    }
}

tokio::task_local! {
    static USER: User;
}

/// The user of the running request, or `None` when anonymous or outside a request.
pub fn current_user() -> Option<User> {
    USER.try_with(Clone::clone).ok()
}

/// Runs `future` with `user` as the current user.
pub async fn scope<F: Future>(user: User, future: F) -> F::Output {
    USER.scope(user, future).await
}

/// An `Authorization` header that is not a bearer token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotBearer;

/// The bearer token of a request: the `Authorization` header, else the named cookie. `Err` for an `Authorization`
/// header that is not a bearer token.
pub fn bearer_token(
    headers: &HeaderMap,
    cookie: Option<&str>,
) -> Result<Option<String>, NotBearer> {
    if let Some(value) = headers.get(header::AUTHORIZATION) {
        let value = value.to_str().map_err(|_| NotBearer)?.trim();
        let (scheme, token) = value.split_once(' ').ok_or(NotBearer)?;
        let token = token.trim();
        return if scheme.eq_ignore_ascii_case("bearer") && !token.is_empty() && !token.contains(' ')
        {
            Ok(Some(token.to_owned()))
        } else {
            Err(NotBearer)
        };
    }
    let Some(name) = cookie else { return Ok(None) };
    Ok(headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|part| {
            let (k, v) = part.split_once('=')?;
            (k.trim() == name).then(|| v.trim().to_owned())
        }))
}

/// The tower layer that authenticates each request. Put it inside [`tars_http::TarsHttpLayer`].
#[derive(Clone)]
pub struct UserContextLayer {
    verifier: TokenVerifier,
    cookie: Option<String>,
    revocation: Option<Arc<dyn RevocationStore>>,
}

impl UserContextLayer {
    pub fn new(verifier: TokenVerifier) -> Self {
        Self {
            verifier,
            cookie: None,
            revocation: None,
        }
    }

    /// Also refuses a revoked `jti` and an `sv` older than the subject's session version: for the service that
    /// issues the tokens (sign-out revokes there). Other services rely on the access token's short lifetime.
    pub fn revocation(mut self, store: Arc<dyn RevocationStore>) -> Self {
        self.revocation = Some(store);
        self
    }

    /// Also reads the token from this cookie when there is no `Authorization` header (tars-identity writes `tars.at`).
    pub fn cookie(mut self, name: impl Into<String>) -> Self {
        self.cookie = Some(name.into());
        self
    }
}

impl<S> Layer<S> for UserContextLayer {
    type Service = UserContextService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        UserContextService {
            inner,
            layer: self.clone(),
        }
    }
}

#[derive(Clone)]
pub struct UserContextService<S> {
    inner: S,
    layer: UserContextLayer,
}

fn invalid_token() -> Response {
    let mut response = problem_response(ProblemDetails::for_status(401, None));
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer error=\"invalid_token\""),
    );
    response
}

impl<S> Service<Request<Body>> for UserContextService<S>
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
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let layer = self.layer.clone();
        Box::pin(async move {
            let token = match bearer_token(request.headers(), layer.cookie.as_deref()) {
                Ok(token) => token,
                Err(NotBearer) => return Ok(invalid_token()),
            };
            let Some(token) = token else {
                return inner.call(request).await;
            };
            match layer.verifier.verify(&token).await {
                Ok(claims) => {
                    if let Some(store) = &layer.revocation {
                        match revoked(store.as_ref(), &claims).await {
                            Ok(false) => {}
                            Ok(true) => return Ok(invalid_token()),
                            Err(error) => return Ok(HttpError::internal(error).into_response()),
                        }
                    }
                    let user = User::from_claims(claims);
                    request.extensions_mut().insert(user.clone());
                    scope(user, inner.call(request)).await
                }
                Err(TokenError::KeysUnavailable(reason)) => {
                    Ok(HttpError::internal(reason).into_response())
                }
                Err(_) => Ok(invalid_token()),
            }
        })
    }
}

async fn revoked(
    store: &dyn RevocationStore,
    claims: &Claims,
) -> Result<bool, tars_identity::StoreError> {
    if let Some(jti) = claims.get("jti").and_then(|v| v.as_str()) {
        if store.is_jti_revoked(jti).await? {
            return Ok(true);
        }
    }
    match claims.get("sv").and_then(|v| v.as_i64()) {
        Some(sv) => Ok(sv < store.session_version(claims.subject()).await?),
        None => Ok(false),
    }
}

/// The signed-in user; 401 `Tars.Unauthorized` for an anonymous request. `Option<CurrentUser>` never rejects.
#[derive(Debug, Clone)]
pub struct CurrentUser(pub User);

impl<S: Send + Sync> FromRequestParts<S> for CurrentUser {
    type Rejection = HttpError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, HttpError> {
        parts
            .extensions
            .get::<User>()
            .cloned()
            .map(CurrentUser)
            .ok_or_else(|| TarsError::of(tars_core::ErrorType::Unauthorized).into())
    }
}

impl<S: Send + Sync> OptionalFromRequestParts<S> for CurrentUser {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Option<Self>, Infallible> {
        Ok(parts.extensions.get::<User>().cloned().map(CurrentUser))
    }
}
