//! The sign-in endpoints of .NET's `MapTarsIdentityEndpoints` and Node's `identityEndpoints`, same paths and bodies:
//! sign-in by password, API key and magic link, refresh and sign-out, each only when its flow is configured. Nest the
//! router inside `UserContextLayer` (sign-out needs the user) and rate-limit its paths; serve discovery and the JWKS
//! with `tars_identity::discovery_router`.

use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use futures::future::BoxFuture;
use serde_json::{Map, Value, json};
use std::sync::Arc;
use tars_core::{ErrorType, TarsError};
use tars_http::HttpError;
use tars_identity::{MagicLinks, RefreshTokens, RevocationStore, TokenIssuer, TokenRequest};
use tars_user_context::CurrentUser;

/// Who signed in, as a sign-in flow resolves it; the issuer turns it into an access token.
#[derive(Debug, Clone, Default)]
pub struct AuthenticationResult {
    /// `sub`: the user id.
    pub subject: String,
    /// The application's own claims (`tenant_key`, `scope`...). They can't replace the claims Tars sets.
    pub claims: Map<String, Value>,
    /// `sv`, when sign-out raises the session version to end every session.
    pub session_version: Option<i64>,
}

/// A sign-in flow's answer: the user, `None` to refuse, or an error of the application.
pub type Resolved = BoxFuture<'static, Result<Option<AuthenticationResult>, TarsError>>;
type Resolve<A> = Arc<dyn Fn(A) -> Resolved + Send + Sync>;

/// How tokens reach the client (.NET's `TokenDeliveryMode`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryMode {
    /// `Authorization` and `X-Refresh-Token` response headers.
    Header,
    /// HttpOnly cookies.
    Cookie,
    /// `{ access_token, refresh_token, expires_at, token_type }`.
    Body,
    /// Cookies for a browser, headers for the rest, told by `X-Client-Type` (`web` or `api`) or by how the request
    /// itself came authenticated.
    Hybrid,
}

#[derive(Debug, Clone)]
pub struct Delivery {
    pub mode: DeliveryMode,
    pub access_cookie: String,
    pub refresh_cookie: String,
    pub cookie_path: String,
    /// The refresh cookie's path, to send it only to the refresh endpoint. Default `cookie_path`.
    pub refresh_cookie_path: Option<String>,
    pub same_site: &'static str,
    pub secure: bool,
    pub refresh_header: String,
    pub client_type_header: String,
}

impl Default for Delivery {
    fn default() -> Self {
        Self {
            mode: DeliveryMode::Header,
            access_cookie: "tars.at".into(),
            refresh_cookie: "tars.rt".into(),
            cookie_path: "/".into(),
            refresh_cookie_path: None,
            same_site: "Lax",
            secure: true,
            refresh_header: "x-refresh-token".into(),
            client_type_header: "x-client-type".into(),
        }
    }
}

/// Sends a magic link: `(target, url, expires_at)`.
pub type SendLink =
    Arc<dyn Fn(String, String, i64) -> BoxFuture<'static, Result<(), TarsError>> + Send + Sync>;

/// `POST sign-in/magic-link/request` with `{ target, returnUrl? }`, then `.../consume` with `{ token }`.
pub struct MagicLinkFlow {
    pub links: MagicLinks,
    /// Sends the link (`url`) to `target` by email or any other channel; `expires_at` in Unix seconds.
    pub send: SendLink,
    /// The user the consumed payload (`{ target, returnUrl? }`) belongs to.
    pub resolve: Resolve<Map<String, Value>>,
    /// Where the link points; the token goes in the `token_parameter` query parameter.
    pub base_url: url::Url,
    pub token_parameter: String,
}

/// The endpoints. Build with [`IdentityEndpoints::new`], add flows, then [`IdentityEndpoints::router`].
pub struct IdentityEndpoints {
    issuer: TokenIssuer,
    /// `aud` and `client_id` of the tokens.
    audience: Vec<String>,
    client_id: String,
    /// Without it, sign-ins give no refresh token and there is no refresh endpoint.
    pub refresh: Option<RefreshTokens>,
    /// `POST sign-in/password` with `{ username, password }`: the application checks the password.
    pub password: Option<Resolve<(String, String)>>,
    /// `POST sign-in/api-key` with the key in `api_key_header`.
    pub api_key: Option<Resolve<String>>,
    pub api_key_header: String,
    pub magic_link: Option<MagicLinkFlow>,
    /// On refresh: the user again (a role changed, an account locked); `None` refuses. Default: same subject and claims.
    pub on_refresh: Option<Resolve<(String, Map<String, Value>)>>,
    /// Sign-out revokes the access token's `jti`, and with `end_all_sessions` every session of the user.
    pub revocation: Option<Arc<dyn RevocationStore>>,
    pub end_all_sessions: bool,
    pub delivery: Delivery,
    /// Absolute origins a `returnUrl` may point to, besides local paths.
    pub allowed_return_url_origins: Vec<String>,
}

const LIMITS: (usize, usize, usize, usize, usize) = (256, 1024, 512, 2048, 512); // username, password, target, returnUrl, API key

fn invalid(detail: impl Into<String>) -> TarsError {
    TarsError::of(ErrorType::Validation).with_detail(detail)
}
fn refused() -> TarsError {
    TarsError::of(ErrorType::Unauthorized).with_detail("Authentication failed.")
}
fn too_long(name: &str, value: Option<&str>, max: usize) -> Result<(), TarsError> {
    match value {
        Some(v) if v.chars().count() > max => {
            Err(invalid(format!("{name} cannot exceed {max} characters.")))
        }
        _ => Ok(()),
    }
}
fn text(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(Into::into)
}
fn header_text(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.trim().is_empty())
        .map(Into::into)
}
fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|part| {
            let (k, v) = part.split_once('=')?;
            (k.trim() == name).then(|| v.trim().replace("%3A", ":"))
        })
        .filter(|v| !v.is_empty())
}
fn body(bytes: &Bytes) -> Map<String, Value> {
    match serde_json::from_slice(bytes) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}
fn json_response(value: Value, mut headers: HeaderMap) -> Response {
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (headers, axum::Json(value)).into_response()
}
fn value(text: &str) -> HeaderValue {
    HeaderValue::from_str(text).expect("a header value")
}

type Endpoint = Arc<IdentityEndpoints>;
type Answer = Result<Response, HttpError>;

impl IdentityEndpoints {
    pub fn new(issuer: TokenIssuer, audience: Vec<String>, client_id: impl Into<String>) -> Self {
        Self {
            issuer,
            audience,
            client_id: client_id.into(),
            refresh: None,
            password: None,
            api_key: None,
            api_key_header: "x-api-key".into(),
            magic_link: None,
            on_refresh: None,
            revocation: None,
            end_all_sessions: false,
            delivery: Delivery::default(),
            allowed_return_url_origins: Vec::new(),
        }
    }

    /// The routes of the configured flows, to nest under the base path (`/identity`).
    pub fn router<S: Clone + Send + Sync + 'static>(self) -> Router<S> {
        let mut router = Router::new().route("/sign-out", post(sign_out));
        if self.password.is_some() {
            router = router.route("/sign-in/password", post(password));
        }
        if self.api_key.is_some() {
            router = router.route("/sign-in/api-key", post(api_key));
        }
        if self.magic_link.is_some() {
            router = router
                .route("/sign-in/magic-link/request", post(magic_link_request))
                .route("/sign-in/magic-link/consume", post(magic_link_consume));
        }
        if self.refresh.is_some() {
            router = router.route("/refresh", post(refresh));
        }
        router.with_state(Arc::new(self))
    }

    fn cookie_header(&self, name: &str, token: &str, path: &str, expires_at: i64) -> HeaderValue {
        let d = &self.delivery;
        let expires = chrono::DateTime::from_timestamp(expires_at, 0).unwrap_or_default();
        value(&format!(
            "{name}={}; Path={path}; Expires={}; HttpOnly{}; SameSite={}",
            token.replace(':', "%3A"),
            expires.format("%a, %d %b %Y %H:%M:%S GMT"),
            if d.secure { "; Secure" } else { "" },
            d.same_site
        ))
    }

    fn mode(&self, headers: &HeaderMap) -> DeliveryMode {
        let d = &self.delivery;
        if d.mode != DeliveryMode::Hybrid {
            return d.mode;
        }
        match header_text(headers, &d.client_type_header)
            .map(|c| c.to_lowercase())
            .as_deref()
        {
            Some("api") => DeliveryMode::Header,
            Some("web") => DeliveryMode::Cookie,
            _ if headers.contains_key(header::AUTHORIZATION) => DeliveryMode::Header,
            _ if cookie(headers, &d.access_cookie).is_some() => DeliveryMode::Cookie,
            _ => DeliveryMode::Header,
        }
    }

    async fn issue(
        &self,
        headers: &HeaderMap,
        result: AuthenticationResult,
        with_refresh: bool,
    ) -> Answer {
        let now = chrono::Utc::now().timestamp();
        let request = TokenRequest {
            subject: result.subject.clone(),
            client_id: self.client_id.clone(),
            audience: self.audience.clone(),
            session_version: result.session_version,
            extra: result.claims.clone(),
            ..TokenRequest::default()
        };
        let access = self.issuer.issue_at(&request, now);
        let expires_at = now + self.issuer.access_token_lifetime().as_secs() as i64;
        let refresh = match (&self.refresh, with_refresh) {
            (Some(tokens), true) => Some(
                tokens
                    .issue(&result.subject, result.claims)
                    .await
                    .map_err(HttpError::internal)?,
            ),
            _ => None,
        };
        let d = &self.delivery;
        let mut out = HeaderMap::new();
        match self.mode(headers) {
            DeliveryMode::Body => {
                let body = json!({ "access_token": access, "refresh_token": refresh.map(|r| r.token), "expires_at": expires_at, "token_type": "Bearer" });
                return Ok(json_response(body, out));
            }
            DeliveryMode::Cookie => {
                out.append(
                    header::SET_COOKIE,
                    self.cookie_header(&d.access_cookie, &access, &d.cookie_path, expires_at),
                );
                if let Some(rt) = refresh {
                    let path = d.refresh_cookie_path.as_deref().unwrap_or(&d.cookie_path);
                    out.append(
                        header::SET_COOKIE,
                        self.cookie_header(&d.refresh_cookie, &rt.token, path, rt.expires_at),
                    );
                }
            }
            _ => {
                out.insert(header::AUTHORIZATION, value(&format!("Bearer {access}")));
                if let Some(rt) = refresh {
                    out.insert(
                        axum::http::HeaderName::from_bytes(d.refresh_header.as_bytes())
                            .expect("a header name"),
                        value(&rt.token),
                    );
                }
            }
        }
        Ok(json_response(
            json!({ "message": "Signed in.", "expiresAt": expires_at }),
            out,
        ))
    }

    fn allowed_return_url(&self, url: &str) -> bool {
        if let Some(rest) = url.strip_prefix('/') {
            return !rest.starts_with('/') && !rest.starts_with('\\');
        }
        match url::Url::parse(url) {
            Ok(u) if u.scheme() == "https" || u.scheme() == "http" => {
                let origin = u.origin().ascii_serialization();
                self.allowed_return_url_origins
                    .iter()
                    .any(|o| o.trim_end_matches('/').eq_ignore_ascii_case(&origin))
            }
            _ => false,
        }
    }

    fn refresh_token(&self, headers: &HeaderMap) -> Option<String> {
        header_text(headers, &self.delivery.refresh_header)
            .or_else(|| cookie(headers, &self.delivery.refresh_cookie))
    }
}

async fn password(State(e): State<Endpoint>, headers: HeaderMap, bytes: Bytes) -> Answer {
    let b = body(&bytes);
    let (Some(username), Some(pass)) = (text(b.get("username")), text(b.get("password"))) else {
        return Err(invalid("Username and Password are required.").into());
    };
    too_long("Username", Some(&username), LIMITS.0)?;
    too_long("Password", Some(&pass), LIMITS.1)?;
    let resolve = e.password.as_ref().expect("routed only when configured");
    let result = resolve((username, pass)).await?.ok_or_else(refused)?;
    e.issue(&headers, result, true).await
}

async fn api_key(State(e): State<Endpoint>, headers: HeaderMap) -> Answer {
    let Some(key) = header_text(&headers, &e.api_key_header) else {
        return Err(invalid(format!("{} header is required.", e.api_key_header)).into());
    };
    too_long("API key", Some(&key), LIMITS.4)?;
    let resolve = e.api_key.as_ref().expect("routed only when configured");
    let result = resolve(key).await?.ok_or_else(refused)?;
    e.issue(&headers, result, true).await
}

async fn magic_link_request(State(e): State<Endpoint>, bytes: Bytes) -> Answer {
    let flow = e.magic_link.as_ref().expect("routed only when configured");
    let b = body(&bytes);
    let (target, return_url) = (text(b.get("target")), text(b.get("returnUrl")));
    let Some(target) = target else {
        return Err(invalid("Target is required.").into());
    };
    too_long("Target", Some(&target), LIMITS.2)?;
    too_long("ReturnUrl", return_url.as_deref(), LIMITS.3)?;
    if return_url
        .as_deref()
        .is_some_and(|u| !e.allowed_return_url(u))
    {
        return Err(invalid("ReturnUrl must be a local path or an allowed origin.").into());
    }
    let mut payload = Map::new();
    payload.insert("target".into(), json!(target));
    if let Some(u) = return_url {
        payload.insert("returnUrl".into(), json!(u));
    }
    let issued = flow
        .links
        .issue(payload)
        .await
        .map_err(HttpError::internal)?;
    let mut url = flow.base_url.clone();
    url.query_pairs_mut()
        .append_pair(&flow.token_parameter, &issued.token);
    (flow.send)(target, url.to_string(), issued.expires_at).await?;
    let expires = chrono::DateTime::from_timestamp(issued.expires_at, 0).unwrap_or_default();
    Ok(axum::Json(json!({ "message": "Magic link sent.", "expiresAt": expires.to_rfc3339_opts(chrono::SecondsFormat::Millis, true) })).into_response())
}

async fn magic_link_consume(
    State(e): State<Endpoint>,
    headers: HeaderMap,
    uri: axum::http::Uri,
    bytes: Bytes,
) -> Answer {
    let flow = e.magic_link.as_ref().expect("routed only when configured");
    let from_query = || {
        url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
            .find(|(k, _)| k == "token")
            .map(|(_, v)| v.into_owned())
    };
    let token = text(body(&bytes).get("token"))
        .or_else(from_query)
        .filter(|t| !t.trim().is_empty());
    let Some(token) = token else {
        return Err(invalid("Token is required.").into());
    };
    let payload = flow
        .links
        .consume(&token)
        .await
        .map_err(HttpError::internal)?
        .ok_or_else(refused)?;
    let result = (flow.resolve)(payload).await?.ok_or_else(refused)?;
    e.issue(&headers, result, true).await
}

async fn refresh(State(e): State<Endpoint>, headers: HeaderMap) -> Answer {
    let tokens = e.refresh.as_ref().expect("routed only when configured");
    let Some(token) = e.refresh_token(&headers) else {
        return Err(invalid("Refresh token is required.").into());
    };
    let (payload, rotate) = tokens
        .consume(&token)
        .await
        .map_err(HttpError::internal)?
        .ok_or_else(refused)?;
    let result = match &e.on_refresh {
        Some(resolve) => resolve((payload.subject, payload.claims))
            .await?
            .ok_or_else(refused)?,
        None => AuthenticationResult {
            subject: payload.subject,
            claims: payload.claims,
            session_version: None,
        },
    };
    e.issue(&headers, result, rotate).await
}

async fn sign_out(
    State(e): State<Endpoint>,
    user: Option<CurrentUser>,
    headers: HeaderMap,
) -> Answer {
    let Some(CurrentUser(user)) = user else {
        return Err(TarsError::of(ErrorType::Unauthorized).into());
    };
    if let (Some(rt), Some(tokens)) = (e.refresh_token(&headers), &e.refresh) {
        tokens.revoke(&rt).await.map_err(HttpError::internal)?;
    }
    if let Some(store) = &e.revocation {
        let (jti, exp) = (
            user.claims.get("jti").and_then(Value::as_str),
            user.claims.get("exp").and_then(Value::as_i64),
        );
        if let (Some(jti), Some(exp)) = (jti, exp) {
            store
                .revoke_jti(jti, exp)
                .await
                .map_err(HttpError::internal)?;
        }
        if e.end_all_sessions {
            store
                .increment_session_version(&user.id)
                .await
                .map_err(HttpError::internal)?;
        }
    }
    let d = &e.delivery;
    let mut out = HeaderMap::new();
    if matches!(d.mode, DeliveryMode::Cookie | DeliveryMode::Hybrid) {
        let refresh_path = d.refresh_cookie_path.as_deref().unwrap_or(&d.cookie_path);
        for (name, path) in [
            (&d.access_cookie, d.cookie_path.as_str()),
            (&d.refresh_cookie, refresh_path),
        ] {
            let secure = if d.secure { "; Secure" } else { "" };
            out.append(
                header::SET_COOKIE,
                value(&format!(
                    "{name}=; Path={path}; Max-Age=0; HttpOnly{secure}; SameSite={}",
                    d.same_site
                )),
            );
        }
    }
    Ok((out, axum::Json(json!({ "message": "Signed out." }))).into_response())
}
