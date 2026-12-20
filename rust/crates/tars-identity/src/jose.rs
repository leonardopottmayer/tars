//! The JOSE pieces Tars needs: JWS compact serialization with ES256 and HS256, and EC public keys as JWK.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hmac::{Hmac, Mac};
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;

/// The algorithms Tars signs and verifies with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Algorithm {
    ES256,
    HS256,
}

impl Algorithm {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "ES256" => Some(Self::ES256),
            "HS256" => Some(Self::HS256),
            _ => None,
        }
    }
}

/// A public key as a JWK (RFC 7517). Only EC P-256 keys are used; other members are kept for round trips.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Jwk {
    pub kty: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crv: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kid: Option<String>,
    #[serde(default, rename = "use", skip_serializing_if = "Option::is_none")]
    pub use_: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alg: Option<String>,
}

impl Jwk {
    /// The P-256 verifying key, when this is one.
    pub fn verifying_key(&self) -> Option<VerifyingKey> {
        if self.kty != "EC" || self.crv.as_deref() != Some("P-256") {
            return None;
        }
        let x = B64.decode(self.x.as_ref()?).ok()?;
        let y = B64.decode(self.y.as_ref()?).ok()?;
        if x.len() != 32 || y.len() != 32 {
            return None;
        }
        let point = p256::EncodedPoint::from_affine_coordinates(
            x.as_slice().into(),
            y.as_slice().into(),
            false,
        );
        VerifyingKey::from_encoded_point(&point).ok()
    }
}

/// A JWK Set.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Jwks {
    pub keys: Vec<Jwk>,
}

/// The key that signs: an ES256 private key with its `kid`, or an HS256 secret.
pub enum SigningKey {
    Es256 {
        kid: String,
        key: p256::ecdsa::SigningKey,
    },
    Hs256 {
        secret: Vec<u8>,
    },
}

impl SigningKey {
    /// A new random P-256 key.
    pub fn generate_es256(kid: impl Into<String>) -> Self {
        Self::Es256 {
            kid: kid.into(),
            key: p256::ecdsa::SigningKey::random(&mut rand_core::OsRng),
        }
    }

    /// A P-256 key from PKCS#8 PEM (`-----BEGIN PRIVATE KEY-----`).
    pub fn es256_from_pem(kid: impl Into<String>, pem: &str) -> Result<Self, p256::pkcs8::Error> {
        use p256::pkcs8::DecodePrivateKey;
        Ok(Self::Es256 {
            kid: kid.into(),
            key: p256::ecdsa::SigningKey::from_pkcs8_pem(pem)?,
        })
    }

    pub fn hs256(secret: impl Into<Vec<u8>>) -> Self {
        Self::Hs256 {
            secret: secret.into(),
        }
    }

    pub fn algorithm(&self) -> Algorithm {
        match self {
            Self::Es256 { .. } => Algorithm::ES256,
            Self::Hs256 { .. } => Algorithm::HS256,
        }
    }

    /// The public JWK of an ES256 key.
    pub fn public_jwk(&self) -> Option<Jwk> {
        let Self::Es256 { kid, key } = self else {
            return None;
        };
        let point = key.verifying_key().to_encoded_point(false);
        Some(Jwk {
            kty: "EC".into(),
            crv: Some("P-256".into()),
            x: Some(B64.encode(point.x()?)),
            y: Some(B64.encode(point.y()?)),
            kid: Some(kid.clone()),
            use_: Some("sig".into()),
            alg: Some("ES256".into()),
        })
    }

    /// `header.payload.signature` with `typ` in the header.
    pub fn sign_jwt(&self, typ: &str, claims: &Value) -> String {
        let header = match self {
            Self::Es256 { kid, .. } => json!({ "alg": "ES256", "typ": typ, "kid": kid }),
            Self::Hs256 { .. } => json!({ "alg": "HS256", "typ": typ }),
        };
        let input = format!(
            "{}.{}",
            B64.encode(header.to_string()),
            B64.encode(claims.to_string())
        );
        let signature = match self {
            Self::Es256 { key, .. } => {
                let signature: Signature = key.sign(input.as_bytes());
                signature.to_bytes().to_vec()
            }
            Self::Hs256 { secret } => hmac(secret, input.as_bytes()),
        };
        format!("{input}.{}", B64.encode(signature))
    }
}

pub(crate) fn hmac(secret: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC takes any key size");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

/// A JWS split into its parts, header and payload decoded.
pub(crate) struct Compact {
    pub header: Value,
    pub payload: Value,
    pub signing_input: String,
    pub signature: Vec<u8>,
}

pub(crate) fn decode(token: &str) -> Option<Compact> {
    let mut parts = token.split('.');
    let (h, p, s) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    let header = serde_json::from_slice(&B64.decode(h).ok()?).ok()?;
    let payload = serde_json::from_slice(&B64.decode(p).ok()?).ok()?;
    Some(Compact {
        header,
        payload,
        signing_input: format!("{h}.{p}"),
        signature: B64.decode(s).ok()?,
    })
}

pub(crate) fn verify_es256(key: &VerifyingKey, input: &[u8], signature: &[u8]) -> bool {
    Signature::from_slice(signature).is_ok_and(|s| key.verify(input, &s).is_ok())
}

pub(crate) fn verify_hs256(secret: &[u8], input: &[u8], signature: &[u8]) -> bool {
    use subtle::ConstantTimeEq;
    hmac(secret, input).ct_eq(signature).into()
}
