//! Protected data (spec/protected-data.md): `{version}.{base64(nonce ‖ ciphertext ‖ tag)}`, AES-256-GCM with the
//! context as additional authenticated data, so a value written by .NET or Node decrypts here and back.

use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::collections::HashMap;

const NONCE: usize = 12;
const TAG: usize = 16;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ProtectionError {
    #[error("key '{0}' is not 32 bytes of base64")]
    InvalidKey(String),
    #[error("key version '{0}' is not configured")]
    UnknownVersion(String),
    #[error("a key version can't be empty or contain '.'")]
    InvalidVersion,
    /// The value is malformed, or doesn't verify with its key and context. Says nothing more on purpose.
    #[error("the protected value could not be unprotected")]
    Invalid,
}

/// Encrypts and decrypts with a key ring; new values use the active key.
#[derive(Clone)]
pub struct SecretProtector {
    keys: HashMap<String, Aes256Gcm>,
    active: String,
}

impl SecretProtector {
    /// Keys as base64 32-byte values by version label; `active` encrypts new values.
    pub fn new<'a>(
        keys: impl IntoIterator<Item = (&'a str, &'a str)>,
        active: &str,
    ) -> Result<Self, ProtectionError> {
        let mut ring = HashMap::new();
        for (version, key) in keys {
            if version.is_empty() || version.contains('.') {
                return Err(ProtectionError::InvalidVersion);
            }
            let bytes = STANDARD
                .decode(key)
                .ok()
                .filter(|b| b.len() == 32)
                .ok_or_else(|| ProtectionError::InvalidKey(version.into()))?;
            ring.insert(
                version.to_owned(),
                Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&bytes)),
            );
        }
        if !ring.contains_key(active) {
            return Err(ProtectionError::UnknownVersion(active.into()));
        }
        Ok(Self {
            keys: ring,
            active: active.into(),
        })
    }

    /// Encrypts `plaintext` bound to `context` (`""` for none) with the active key and a new random nonce.
    pub fn protect(&self, plaintext: &str, context: &str) -> String {
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let sealed = self.keys[&self.active]
            .encrypt(
                &nonce,
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: context.as_bytes(),
                },
            )
            .expect("AES-GCM encryption does not fail for these sizes");
        let mut payload = nonce.to_vec();
        payload.extend(sealed);
        format!("{}.{}", self.active, STANDARD.encode(payload))
    }

    /// Decrypts a value with the key its prefix names, or fails without a partial result.
    pub fn unprotect(&self, protected: &str, context: &str) -> Result<String, ProtectionError> {
        let (version, payload) = protected.split_once('.').ok_or(ProtectionError::Invalid)?;
        let key = self.keys.get(version).ok_or(ProtectionError::Invalid)?;
        let bytes = STANDARD
            .decode(payload)
            .map_err(|_| ProtectionError::Invalid)?;
        if bytes.len() < NONCE + TAG {
            return Err(ProtectionError::Invalid);
        }
        let (nonce, sealed) = bytes.split_at(NONCE);
        let plain = key
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: sealed,
                    aad: context.as_bytes(),
                },
            )
            .map_err(|_| ProtectionError::Invalid)?;
        String::from_utf8(plain).map_err(|_| ProtectionError::Invalid)
    }

    /// The version of the active key, to find values to re-encrypt after a rotation.
    pub fn active_version(&self) -> &str {
        &self.active
    }
}
