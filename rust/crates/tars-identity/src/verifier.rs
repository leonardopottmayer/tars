use crate::jose::{self, Algorithm, Jwks};
use serde_json::{Map, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

/// Why a token was refused. A refused token is a 401; [`TokenError::KeysUnavailable`] (the issuer can't be reached)
/// is the server's problem.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TokenError {
    #[error("the token is malformed")]
    Malformed,
    #[error("the algorithm '{0}' is not accepted")]
    Algorithm(String),
    #[error("the token type is not at+jwt")]
    Type,
    #[error("no published key matches the token")]
    UnknownKey,
    #[error("the signature does not verify")]
    Signature,
    #[error("the issuer is not accepted")]
    Issuer,
    #[error("the token is not for this audience")]
    Audience,
    #[error("the token has expired")]
    Expired,
    #[error("the token is not valid yet")]
    NotYetValid,
    #[error("the claim '{0}' is missing")]
    MissingClaim(&'static str),
    #[error("the signing keys could not be fetched: {0}")]
    KeysUnavailable(String),
}

/// The verified claims, with typed access to the ones the spec names.
#[derive(Debug, Clone, PartialEq)]
pub struct Claims(pub Map<String, Value>);

impl Claims {
    fn str(&self, name: &str) -> Option<&str> {
        self.0.get(name).and_then(Value::as_str)
    }
    pub fn subject(&self) -> &str {
        self.str("sub").unwrap_or_default()
    }
    pub fn client_id(&self) -> &str {
        self.str("client_id").unwrap_or_default()
    }
    pub fn tenant_key(&self) -> Option<&str> {
        self.str("tenant_key")
    }
    pub fn scopes(&self) -> Vec<&str> {
        self.str("scope")
            .map(|s| s.split_whitespace().collect())
            .unwrap_or_default()
    }
    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0.get(name)
    }
}

/// Where the verifier's keys come from.
pub enum KeySource {
    /// A fixed key set.
    Static(Jwks),
    /// An HS256 shared secret.
    Secret(Vec<u8>),
    /// `{issuer}{path}` (OpenID Connect Discovery), then its `jwks_uri`, cached; refetched once for an unknown `kid`,
    /// at most every 30 seconds.
    Discovery { path: String },
}

/// What a verifier accepts.
#[derive(Debug, Clone)]
pub struct VerifierOptions {
    pub issuer: String,
    /// Any of these in `aud` is accepted.
    pub audience: Vec<String>,
    /// Default `[ES256]`. `none` is never accepted.
    pub algorithms: Vec<Algorithm>,
    /// Default 60 seconds.
    pub clock_skew: Duration,
}

impl VerifierOptions {
    pub fn new(issuer: impl Into<String>, audience: impl Into<String>) -> Self {
        Self {
            issuer: issuer.into(),
            audience: vec![audience.into()],
            algorithms: vec![Algorithm::ES256],
            clock_skew: Duration::from_secs(60),
        }
    }
}

struct Cached {
    jwks: Jwks,
    fetched: Option<Instant>,
}

/// Checks tokens as spec/tokens.md says: signature, `typ`, `iss`, `aud`, `nbf`, `exp` and the required claims.
#[derive(Clone)]
pub struct TokenVerifier {
    options: Arc<VerifierOptions>,
    source: Arc<KeySource>,
    cache: Arc<RwLock<Cached>>,
    http: reqwest::Client,
}

impl TokenVerifier {
    pub fn new(options: VerifierOptions, source: KeySource) -> Self {
        let jwks = match &source {
            KeySource::Static(jwks) => jwks.clone(),
            _ => Jwks::default(),
        };
        Self {
            options: Arc::new(options),
            source: Arc::new(source),
            cache: Arc::new(RwLock::new(Cached {
                jwks,
                fetched: None,
            })),
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .expect("http client"),
        }
    }

    /// Discovery from the issuer URL, the usual setup.
    pub fn discovery(options: VerifierOptions) -> Self {
        Self::new(
            options,
            KeySource::Discovery {
                path: "/.well-known/openid-configuration".into(),
            },
        )
    }

    pub async fn verify(&self, token: &str) -> Result<Claims, TokenError> {
        self.verify_at(token, crate::unix_now()).await
    }

    /// Verifies at `now` (seconds since the epoch).
    pub async fn verify_at(&self, token: &str, now: i64) -> Result<Claims, TokenError> {
        let jws = jose::decode(token).ok_or(TokenError::Malformed)?;
        let alg_name = jws.header["alg"].as_str().ok_or(TokenError::Malformed)?;
        let alg = Algorithm::parse(alg_name)
            .filter(|a| self.options.algorithms.contains(a))
            .ok_or_else(|| TokenError::Algorithm(alg_name.into()))?;
        let typ = jws.header["typ"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        if typ != "at+jwt" && typ != "application/at+jwt" {
            return Err(TokenError::Type);
        }
        let valid = match alg {
            Algorithm::HS256 => match self.source.as_ref() {
                KeySource::Secret(secret) => {
                    jose::verify_hs256(secret, jws.signing_input.as_bytes(), &jws.signature)
                }
                _ => return Err(TokenError::UnknownKey),
            },
            Algorithm::ES256 => {
                let kid = jws.header["kid"].as_str();
                let key = self.key(kid).await?.ok_or(TokenError::UnknownKey)?;
                jose::verify_es256(&key, jws.signing_input.as_bytes(), &jws.signature)
            }
        };
        if !valid {
            return Err(TokenError::Signature);
        }
        let claims = match jws.payload {
            Value::Object(map) => Claims(map),
            _ => return Err(TokenError::Malformed),
        };
        self.check_claims(&claims, now)?;
        Ok(claims)
    }

    fn check_claims(&self, claims: &Claims, now: i64) -> Result<(), TokenError> {
        for name in ["sub", "client_id", "jti", "iat", "exp"] {
            if claims.get(name).is_none_or(Value::is_null) {
                return Err(TokenError::MissingClaim(name));
            }
        }
        if claims.str("iss") != Some(self.options.issuer.as_str()) {
            return Err(TokenError::Issuer);
        }
        let audiences: Vec<&str> = match claims.get("aud") {
            Some(Value::String(a)) => vec![a.as_str()],
            Some(Value::Array(list)) => list.iter().filter_map(Value::as_str).collect(),
            _ => vec![],
        };
        if !audiences
            .iter()
            .any(|a| self.options.audience.iter().any(|b| b == a))
        {
            return Err(TokenError::Audience);
        }
        let skew = self.options.clock_skew.as_secs() as i64;
        let exp = claims
            .get("exp")
            .and_then(Value::as_i64)
            .ok_or(TokenError::Malformed)?;
        if now - skew >= exp {
            return Err(TokenError::Expired);
        }
        if let Some(nbf) = claims.get("nbf") {
            if nbf.as_i64().ok_or(TokenError::Malformed)? > now + skew {
                return Err(TokenError::NotYetValid);
            }
        }
        Ok(())
    }

    async fn key(
        &self,
        kid: Option<&str>,
    ) -> Result<Option<p256::ecdsa::VerifyingKey>, TokenError> {
        let find = |jwks: &Jwks| {
            jwks.keys
                .iter()
                .filter(|k| kid.is_none() || k.kid.as_deref() == kid)
                .find_map(|k| k.verifying_key())
        };
        if let Some(key) = find(&self.cache.read().await.jwks) {
            return Ok(Some(key));
        }
        let KeySource::Discovery { path } = self.source.as_ref() else {
            return Ok(None);
        };
        let mut cache = self.cache.write().await;
        if let Some(key) = find(&cache.jwks) {
            return Ok(Some(key));
        }
        if cache
            .fetched
            .is_some_and(|at| at.elapsed() < Duration::from_secs(30))
        {
            return Ok(None);
        }
        cache.jwks = self.fetch(path).await?;
        cache.fetched = Some(Instant::now());
        Ok(find(&cache.jwks))
    }

    async fn fetch(&self, path: &str) -> Result<Jwks, TokenError> {
        let unavailable = |e: reqwest::Error| TokenError::KeysUnavailable(e.to_string());
        let url = format!("{}{path}", self.options.issuer.trim_end_matches('/'));
        let document: Value = self
            .http
            .get(&url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(unavailable)?
            .json()
            .await
            .map_err(unavailable)?;
        let jwks_uri = document["jwks_uri"]
            .as_str()
            .ok_or_else(|| TokenError::KeysUnavailable(format!("{url} has no jwks_uri")))?;
        self.http
            .get(jwks_uri)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(unavailable)?
            .json()
            .await
            .map_err(unavailable)
    }
}
