//! Access tokens (spec/tokens.md): JWTs signed with ES256 by default (HS256 for a single service), the RFC 9068 profile
//! (`typ: at+jwt`, `client_id`, `jti`), keys published as a JWK Set and found through OpenID Connect Discovery.
//!
//! - [`TokenIssuer`] signs tokens; [`discovery_router`] serves `/.well-known/openid-configuration` and the JWKS.
//! - [`TokenVerifier`] checks a token the way every Tars service does, with keys from a [`KeySource`].
//!
//! - [`RefreshTokens`], [`MagicLinks`] and [`RevocationStore`] are what a sign-in leaves behind.
//!
//! JWS is implemented here over RustCrypto (decision 15), so the checks are exactly the spec's.

mod jose;
mod session;
mod verifier;

pub use jose::{Algorithm, Jwk, Jwks, SigningKey};
pub use session::{
    IssuedSecret, MagicLinkStore, MagicLinks, MemoryMagicLinkStore, MemoryRefreshTokenStore,
    MemoryRevocationStore, RefreshTokenPayload, RefreshTokenStore, RefreshTokens, RevocationStore,
    StoreError, hash_secret,
};
pub use verifier::{Claims, KeySource, TokenError, TokenVerifier, VerifierOptions};

use serde_json::{Map, Value, json};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub(crate) fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

/// What a new token is for.
#[derive(Debug, Clone, Default)]
pub struct TokenRequest {
    pub subject: String,
    pub client_id: String,
    /// The audiences; one becomes a string, several an array.
    pub audience: Vec<String>,
    pub scope: Option<String>,
    pub tenant_key: Option<String>,
    /// Session version (`sv`).
    pub session_version: Option<i64>,
    /// The application's own claims. Must not reuse the spec's names.
    pub extra: Map<String, Value>,
}

/// Signs access tokens for one issuer.
#[derive(Clone)]
pub struct TokenIssuer {
    issuer: String,
    key: Arc<SigningKey>,
    lifetime: Duration,
}

impl TokenIssuer {
    /// `issuer` is the issuer URL (the `iss` claim and where discovery starts). Lifetime default 15 minutes.
    pub fn new(issuer: impl Into<String>, key: SigningKey) -> Self {
        Self {
            issuer: issuer.into(),
            key: Arc::new(key),
            lifetime: Duration::from_secs(15 * 60),
        }
    }

    pub fn lifetime(mut self, lifetime: Duration) -> Self {
        self.lifetime = lifetime;
        self
    }

    /// How long a token lives.
    pub fn access_token_lifetime(&self) -> Duration {
        self.lifetime
    }

    pub fn issuer(&self) -> &str {
        &self.issuer
    }

    /// The public keys to publish (empty for HS256: a shared secret is never published).
    pub fn jwks(&self) -> Jwks {
        Jwks {
            keys: self.key.public_jwk().into_iter().collect(),
        }
    }

    /// A signed token for `request`, issued now.
    pub fn issue(&self, request: &TokenRequest) -> String {
        self.issue_at(request, unix_now())
    }

    /// A signed token issued at `now` (seconds since the epoch).
    pub fn issue_at(&self, request: &TokenRequest, now: i64) -> String {
        let mut claims = request.extra.clone();
        let audience = match request.audience.as_slice() {
            [one] => json!(one),
            many => json!(many),
        };
        for (name, value) in [
            ("iss", json!(self.issuer)),
            ("aud", audience),
            ("sub", json!(request.subject)),
            ("client_id", json!(request.client_id)),
            ("jti", json!(uuid::Uuid::new_v4().simple().to_string())),
            ("iat", json!(now)),
            ("nbf", json!(now)),
            ("exp", json!(now + self.lifetime.as_secs() as i64)),
        ] {
            claims.insert(name.into(), value);
        }
        let optional = [
            ("scope", request.scope.as_ref().map(|s| json!(s))),
            ("tenant_key", request.tenant_key.as_ref().map(|s| json!(s))),
            ("sv", request.session_version.map(|v| json!(v))),
        ];
        for (name, value) in optional {
            if let Some(value) = value {
                claims.insert(name.into(), value);
            }
        }
        self.key.sign_jwt("at+jwt", &Value::Object(claims))
    }
}

/// `/.well-known/openid-configuration` (with `issuer` and `jwks_uri`) and `/.well-known/jwks.json` for `issuer`.
pub fn discovery_router<S: Clone + Send + Sync + 'static>(issuer: &TokenIssuer) -> axum::Router<S> {
    use axum::routing::get;
    let base = issuer.issuer().trim_end_matches('/').to_owned();
    let configuration =
        json!({ "issuer": issuer.issuer(), "jwks_uri": format!("{base}/.well-known/jwks.json") });
    let jwks = serde_json::to_value(issuer.jwks()).expect("jwks serialize");
    axum::Router::new()
        .route(
            "/.well-known/openid-configuration",
            get(move || async move { axum::Json(configuration) }),
        )
        .route(
            "/.well-known/jwks.json",
            get(move || async move { axum::Json(jwks) }),
        )
}
