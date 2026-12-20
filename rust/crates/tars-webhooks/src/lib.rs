//! Webhooks as spec/webhooks.md says, with Standard Webhooks 1.0: `v1` (HMAC-SHA256 over `{id}.{timestamp}.{body}`)
//! and `v2a` (Ed25519 over the SHA-256 of `{endpointId}.{id}.{timestamp}.{body}`), several signatures per header for
//! rotation, a 5-minute tolerance both ways; plus RFC 9530 content digests and the delivery outcomes and schedule.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use ed25519_dalek::{Signer, Verifier};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256, Sha512};
use std::time::Duration;
use subtle::ConstantTimeEq;
use tars_core::TarsError;

pub const INVALID_SIGNATURE: &str = "Tars.Webhooks.InvalidSignature";
pub const TIMESTAMP_OUT_OF_RANGE: &str = "Tars.Webhooks.TimestampOutOfRange";

fn invalid(detail: &str) -> TarsError {
    TarsError::unauthorized(INVALID_SIGNATURE, detail)
}

/// A key that signs: a `v1` secret or a `v2a` private key bound to an endpoint.
#[derive(Clone)]
pub enum SigningKey {
    V1(Vec<u8>),
    V2a {
        key: Box<ed25519_dalek::SigningKey>,
        endpoint_id: String,
    },
}

/// A key a receiver trusts.
#[derive(Clone)]
pub enum TrustedKey {
    V1(Vec<u8>),
    V2a(ed25519_dalek::VerifyingKey),
}

fn decode(value: &str, prefix: &str) -> Result<Vec<u8>, TarsError> {
    value
        .strip_prefix(prefix)
        .and_then(|v| STANDARD.decode(v).ok())
        .ok_or_else(|| {
            TarsError::of(tars_core::ErrorType::Validation)
                .with_detail(format!("expected a '{prefix}' key"))
        })
}

/// A new `whsec_` secret of 32 random bytes.
pub fn generate_secret() -> String {
    format!("whsec_{}", STANDARD.encode(rand::random::<[u8; 32]>()))
}

/// A new `v2a` pair: (`whsk_` private, `whpk_` public).
pub fn generate_key_pair() -> (String, String) {
    let key = ed25519_dalek::SigningKey::generate(&mut rand::rngs::OsRng);
    (
        format!("whsk_{}", STANDARD.encode(key.to_bytes())),
        format!("whpk_{}", STANDARD.encode(key.verifying_key().to_bytes())),
    )
}

impl SigningKey {
    /// A `whsec_` secret of 24 to 64 bytes.
    pub fn v1(secret: &str) -> Result<Self, TarsError> {
        let bytes = decode(secret, "whsec_")?;
        if !(24..=64).contains(&bytes.len()) {
            return Err(invalid("A v1 secret is 24 to 64 bytes."));
        }
        Ok(Self::V1(bytes))
    }

    /// A `whsk_` seed, for the endpoint `endpoint_id` (no `.`).
    pub fn v2a(private_key: &str, endpoint_id: &str) -> Result<Self, TarsError> {
        let seed: [u8; 32] = decode(private_key, "whsk_")?
            .try_into()
            .map_err(|_| invalid("A v2a private key is 32 bytes."))?;
        if endpoint_id.is_empty() || endpoint_id.contains('.') {
            return Err(invalid("An endpoint id can't be empty or contain '.'."));
        }
        Ok(Self::V2a {
            key: Box::new(ed25519_dalek::SigningKey::from_bytes(&seed)),
            endpoint_id: endpoint_id.to_owned(),
        })
    }

    /// `v1,{base64}` or `v2a,{base64}`.
    pub fn sign(&self, id: &str, timestamp: i64, body: &[u8]) -> String {
        match self {
            Self::V1(secret) => format!(
                "v1,{}",
                STANDARD.encode(hmac_v1(secret, id, timestamp, body))
            ),
            Self::V2a { key, endpoint_id } => format!(
                "v2a,{}",
                STANDARD.encode(
                    key.sign(&digest_v2a(endpoint_id, id, timestamp, body))
                        .to_bytes()
                )
            ),
        }
    }
}

impl TrustedKey {
    pub fn v1(secret: &str) -> Result<Self, TarsError> {
        let SigningKey::V1(bytes) = SigningKey::v1(secret)? else {
            unreachable!()
        };
        Ok(Self::V1(bytes))
    }

    pub fn v2a(public_key: &str) -> Result<Self, TarsError> {
        let bytes: [u8; 32] = decode(public_key, "whpk_")?
            .try_into()
            .map_err(|_| invalid("A v2a public key is 32 bytes."))?;
        Ok(Self::V2a(
            ed25519_dalek::VerifyingKey::from_bytes(&bytes)
                .map_err(|_| invalid("Not an Ed25519 public key."))?,
        ))
    }
}

fn hmac_v1(secret: &[u8], id: &str, timestamp: i64, body: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("any key length");
    mac.update(format!("{id}.{timestamp}.").as_bytes());
    mac.update(body);
    mac.finalize().into_bytes().to_vec()
}

fn digest_v2a(endpoint_id: &str, id: &str, timestamp: i64, body: &[u8]) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(format!("{endpoint_id}.{id}.{timestamp}.").as_bytes());
    hash.update(body);
    hash.finalize().into()
}

/// The `webhook-*` headers of one attempt: id, timestamp, and one signature per key (rotation).
pub fn sign_headers(
    keys: &[SigningKey],
    id: &str,
    timestamp: i64,
    body: &[u8],
) -> [(&'static str, String); 3] {
    let signatures: Vec<String> = keys.iter().map(|k| k.sign(id, timestamp, body)).collect();
    [
        ("webhook-id", id.to_owned()),
        ("webhook-timestamp", timestamp.to_string()),
        ("webhook-signature", signatures.join(" ")),
    ]
}

/// Checks a received webhook, before its body is parsed.
#[derive(Clone)]
pub struct WebhookVerifier {
    keys: Vec<TrustedKey>,
    /// The receiver's id at the sender, for `v2a`.
    endpoint_id: Option<String>,
    tolerance: i64,
}

impl WebhookVerifier {
    pub fn new(keys: Vec<TrustedKey>, endpoint_id: Option<String>) -> Self {
        Self {
            keys,
            endpoint_id,
            tolerance: 300,
        }
    }

    pub fn tolerance(mut self, seconds: i64) -> Self {
        self.tolerance = seconds;
        self
    }

    /// Verifies at `now` (unix seconds): any trusted key verifying any signature accepts; unknown versions are
    /// ignored. Fails with 401 `Tars.Webhooks.InvalidSignature` or `Tars.Webhooks.TimestampOutOfRange`.
    pub fn verify(
        &self,
        id: Option<&str>,
        timestamp: Option<&str>,
        signatures: Option<&str>,
        body: &[u8],
        now: i64,
    ) -> Result<(), TarsError> {
        let (Some(id), Some(timestamp), Some(signatures)) = (id, timestamp, signatures) else {
            return Err(invalid(
                "The webhook-id, webhook-timestamp and webhook-signature headers are required.",
            ));
        };
        let timestamp: i64 = timestamp
            .trim()
            .parse()
            .map_err(|_| invalid("The webhook-timestamp is not a number."))?;
        if (now - timestamp).abs() > self.tolerance {
            return Err(TarsError::unauthorized(
                TIMESTAMP_OUT_OF_RANGE,
                "The webhook-timestamp is outside the tolerance.",
            ));
        }
        for signature in signatures.split(' ') {
            let Some((version, value)) = signature.split_once(',') else {
                continue;
            };
            let Ok(value) = STANDARD.decode(value) else {
                continue;
            };
            let ok = self.keys.iter().any(|key| match (version, key) {
                ("v1", TrustedKey::V1(secret)) => {
                    hmac_v1(secret, id, timestamp, body).ct_eq(&value).into()
                }
                ("v2a", TrustedKey::V2a(public)) => match (
                    &self.endpoint_id,
                    ed25519_dalek::Signature::from_slice(&value),
                ) {
                    (Some(endpoint), Ok(sig)) => public
                        .verify(&digest_v2a(endpoint, id, timestamp, body), &sig)
                        .is_ok(),
                    _ => false,
                },
                _ => false,
            });
            if ok {
                return Ok(());
            }
        }
        Err(invalid("No signature verifies with a trusted key."))
    }

    /// [`WebhookVerifier::verify`] on request headers, at the current time.
    pub fn verify_headers(
        &self,
        headers: &reqwest::header::HeaderMap,
        body: &[u8],
    ) -> Result<(), TarsError> {
        let get = |name| {
            headers
                .get(name)
                .and_then(|v: &reqwest::header::HeaderValue| v.to_str().ok())
        };
        self.verify(
            get("webhook-id"),
            get("webhook-timestamp"),
            get("webhook-signature"),
            body,
            chrono::Utc::now().timestamp(),
        )
    }
}

/// RFC 9530 `content-digest` of `body`: `sha-256` or `sha-512`.
pub fn content_digest(algorithm: &str, body: &[u8]) -> Option<String> {
    let hash = match algorithm {
        "sha-256" => Sha256::digest(body).to_vec(),
        "sha-512" => Sha512::digest(body).to_vec(),
        _ => return None,
    };
    Some(format!("{algorithm}=:{}:", STANDARD.encode(hash)))
}

/// Standard Webhooks' delay before attempts 1 to 10.
pub const SCHEDULE: [u64; 10] = [0, 5, 300, 1800, 7200, 18000, 36000, 50400, 72000, 86400];
pub const MAX_ATTEMPTS: u32 = 10;
pub const TIMEOUT: Duration = Duration::from_secs(15);

/// What an answer means for the message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Delivered,
    Retry,
    /// `410 Gone`: the endpoint is disabled.
    Disable,
}

/// The outcome of a status; `None` is no answer (timeout, connection error).
pub fn outcome(status: Option<u16>) -> Outcome {
    match status {
        Some(200..=299) => Outcome::Delivered,
        Some(410) => Outcome::Disable,
        _ => Outcome::Retry,
    }
}

/// The delay before the next attempt after `failed_attempt` failed at `failed_at` (unix seconds), at least the
/// schedule and at least `Retry-After` (seconds or an HTTP date); `None` after the last attempt. No jitter.
pub fn next_attempt(failed_attempt: u32, retry_after: Option<&str>, failed_at: i64) -> Option<u64> {
    let scheduled = *SCHEDULE.get(failed_attempt as usize)?;
    let asked = retry_after.and_then(|v| {
        v.trim().parse::<u64>().ok().or_else(|| {
            let at = chrono::DateTime::parse_from_rfc2822(v.trim())
                .ok()?
                .timestamp();
            u64::try_from(at - failed_at).ok()
        })
    });
    Some(scheduled.max(asked.unwrap_or(0)))
}

/// One webhook to one endpoint.
#[derive(Clone)]
pub struct Endpoint {
    pub url: String,
    pub keys: Vec<SigningKey>,
}

/// The result of one attempt.
#[derive(Debug, Clone)]
pub struct Attempt {
    pub outcome: Outcome,
    pub status: Option<u16>,
    /// The delay before the next attempt, or `None` when delivered, disabled, or out of attempts.
    pub retry_in: Option<Duration>,
}

/// Sends attempt `attempt` (from 1) of the message `id` with `body`, signed now. Redirects are not followed and the
/// client should have the 15 s timeout ([`client`]). Persisting the attempt (the outbox) is the caller's.
pub async fn deliver(
    client: &reqwest::Client,
    endpoint: &Endpoint,
    id: &str,
    body: &[u8],
    attempt: u32,
) -> Attempt {
    let now = chrono::Utc::now().timestamp();
    let mut request = client
        .post(&endpoint.url)
        .header("content-type", "application/json")
        .body(body.to_vec());
    for (name, value) in sign_headers(&endpoint.keys, id, now, body) {
        request = request.header(name, value);
    }
    let (status, retry_after) = match request.send().await {
        Ok(r) => (
            Some(r.status().as_u16()),
            r.headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned),
        ),
        Err(_) => (None, None),
    };
    let outcome = outcome(status);
    let retry_in = (outcome == Outcome::Retry)
        .then(|| {
            next_attempt(
                attempt,
                retry_after
                    .as_deref()
                    .filter(|_| matches!(status, Some(429 | 503))),
                now,
            )
        })
        .flatten()
        .map(Duration::from_secs);
    Attempt {
        outcome,
        status,
        retry_in,
    }
}

/// A client for [`deliver`]: 15 s timeout, no redirects.
pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("client builds")
}
