//! TOTP as spec/totp.md says: SHA-1, 6 digits, 30-second steps; a 20-byte Base32 secret stored as protected data
//! (context `tars.totp.{userId}`); codes checked in constant time against the current step ±1, never a step at or
//! before the last one used; 10 single-use recovery codes stored as SHA-256 of their normalized form.

use async_trait::async_trait;
use data_encoding::BASE32_NOPAD;
use hmac::{Hmac, Mac};
use rand::{Rng, RngCore};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tars_core::{ErrorType, TarsError};
use tars_data_protection::SecretProtector;

/// Error codes of the contract.
pub mod codes {
    pub const NOT_ENABLED: &str = "Tars.Totp.NotEnabled";
    pub const ALREADY_ENABLED: &str = "Tars.Totp.AlreadyEnabled";
    pub const INVALID_CODE: &str = "Tars.Totp.InvalidCode";
}

const STEP: u64 = 30;

/// The step of a unix time: `floor(seconds / 30)`.
pub fn step_of(unix: u64) -> u64 {
    unix / STEP
}

/// A new secret: 20 random bytes in Base32, uppercase, unpadded (32 characters).
pub fn generate_secret() -> String {
    let mut bytes = [0u8; 20];
    rand::thread_rng().fill_bytes(&mut bytes);
    BASE32_NOPAD.encode(&bytes)
}

/// The 6-digit code of `step` (RFC 4226 dynamic truncation over HMAC-SHA1). `None` for a secret that isn't Base32.
pub fn code_at(secret: &str, step: u64) -> Option<String> {
    let key = BASE32_NOPAD
        .decode(secret.trim_end_matches('=').to_ascii_uppercase().as_bytes())
        .ok()?;
    let mut mac = Hmac::<sha1::Sha1>::new_from_slice(&key).ok()?;
    mac.update(&step.to_be_bytes());
    let hash = mac.finalize().into_bytes();
    let offset = (hash[19] & 0x0f) as usize;
    let value = u32::from_be_bytes([
        hash[offset] & 0x7f,
        hash[offset + 1],
        hash[offset + 2],
        hash[offset + 3],
    ]);
    Some(format!("{:06}", value % 1_000_000))
}

/// The enrollment URI the QR code holds.
pub fn enrollment_uri(issuer: &str, account: &str, secret: &str) -> String {
    let issuer = encode(issuer);
    format!(
        "otpauth://totp/{issuer}:{}?secret={secret}&issuer={issuer}&algorithm=SHA1&digits=6&period=30",
        encode(account)
    )
}

/// Percent-encodes all but the RFC 3986 unreserved characters.
fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// The step `code` matches at `now` (current, one before or one after), when it is later than `last_used_step`.
/// Spaces are ignored; anything that is not 6 digits fails.
pub fn verify(secret: &str, code: &str, now: u64, last_used_step: Option<u64>) -> Option<u64> {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let current = step_of(now);
    let mut matched = None;
    for step in [current.saturating_sub(1), current, current + 1] {
        let expected = code_at(secret, step)?;
        if bool::from(expected.as_bytes().ct_eq(code.as_bytes())) {
            matched = Some(step);
        }
    }
    matched.filter(|step| last_used_step.is_none_or(|last| *step > last))
}

const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// 10 new recovery codes, shown as `XXXXX-XXXXX`.
pub fn generate_recovery_codes() -> Vec<String> {
    let mut rng = rand::thread_rng();
    (0..10)
        .map(|_| {
            let chars: String = (0..10)
                .map(|_| ALPHABET[rng.gen_range(0..32)] as char)
                .collect();
            format!("{}-{}", &chars[..5], &chars[5..])
        })
        .collect()
}

/// Uppercase, without `-` and spaces.
pub fn normalize_recovery_code(code: &str) -> String {
    code.chars()
        .filter(|c| *c != '-' && !c.is_whitespace())
        .collect::<String>()
        .to_ascii_uppercase()
}

/// What is stored for a recovery code: the lowercase hex SHA-256 of its normalized form.
pub fn hash_recovery_code(code: &str) -> String {
    Sha256::digest(normalize_recovery_code(code).as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A user's TOTP state, as stored.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TotpRecord {
    /// The secret as protected data.
    pub protected_secret: String,
    pub enabled: bool,
    pub last_used_step: Option<u64>,
}

/// Where TOTP state lives. The two `try_*` methods must be atomic (a conditional update): two requests with the same
/// code, or the same recovery code, must not both pass.
#[async_trait]
pub trait TotpStore: Send + Sync {
    async fn get(&self, user_id: &str) -> Result<Option<TotpRecord>, TarsError>;
    async fn save(&self, user_id: &str, record: TotpRecord) -> Result<(), TarsError>;
    async fn delete(&self, user_id: &str) -> Result<(), TarsError>;
    /// Records `step` only when it is greater than the stored last step; true when recorded.
    async fn try_record_step(&self, user_id: &str, step: u64) -> Result<bool, TarsError>;
    /// Replaces the user's recovery code hashes.
    async fn replace_recovery_codes(
        &self,
        user_id: &str,
        hashes: Vec<String>,
    ) -> Result<(), TarsError>;
    /// Removes `hash` when the user has it; true when it was there.
    async fn try_consume_recovery_code(&self, user_id: &str, hash: &str)
    -> Result<bool, TarsError>;
}

/// What the user sees when enrollment begins.
#[derive(Debug, Clone)]
pub struct Enrollment {
    pub secret: String,
    pub uri: String,
}

/// Enrollment and verification over a store.
#[derive(Clone)]
pub struct Totp {
    store: Arc<dyn TotpStore>,
    protector: SecretProtector,
    issuer: String,
}

fn invalid_code() -> TarsError {
    TarsError::new(
        ErrorType::Unauthorized,
        codes::INVALID_CODE,
        "The code is not valid.",
    )
}

fn not_enabled() -> TarsError {
    TarsError::new(
        ErrorType::Validation,
        codes::NOT_ENABLED,
        "Two-factor authentication is not enabled.",
    )
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}

impl Totp {
    /// `issuer` is the application's name in authenticator apps.
    pub fn new(
        store: Arc<dyn TotpStore>,
        protector: SecretProtector,
        issuer: impl Into<String>,
    ) -> Self {
        Self {
            store,
            protector,
            issuer: issuer.into(),
        }
    }

    fn context(user_id: &str) -> String {
        format!("tars.totp.{user_id}")
    }

    /// Stores a new pending secret, replacing any pending one. Refused while TOTP is enabled.
    pub async fn begin(&self, user_id: &str, account: &str) -> Result<Enrollment, TarsError> {
        if self.store.get(user_id).await?.is_some_and(|r| r.enabled) {
            return Err(TarsError::new(
                ErrorType::Conflict,
                codes::ALREADY_ENABLED,
                "Two-factor authentication is already enabled.",
            ));
        }
        let secret = generate_secret();
        let record = TotpRecord {
            protected_secret: self.protector.protect(&secret, &Self::context(user_id)),
            enabled: false,
            last_used_step: None,
        };
        self.store.save(user_id, record).await?;
        Ok(Enrollment {
            uri: enrollment_uri(&self.issuer, account, &secret),
            secret,
        })
    }

    /// Checks a code of the pending secret, enables TOTP and returns the recovery codes (shown once).
    pub async fn confirm(&self, user_id: &str, code: &str) -> Result<Vec<String>, TarsError> {
        let record = self
            .store
            .get(user_id)
            .await?
            .filter(|r| !r.enabled)
            .ok_or_else(not_enabled)?;
        let secret = self.secret(user_id, &record)?;
        let step = verify(&secret, code, unix_now(), None).ok_or_else(invalid_code)?;
        self.store
            .save(
                user_id,
                TotpRecord {
                    enabled: true,
                    last_used_step: Some(step),
                    ..record
                },
            )
            .await?;
        self.regenerate_recovery_codes(user_id).await
    }

    /// Checks a code, or a recovery code when it is not 6 digits. Each code and recovery code passes once.
    pub async fn verify(&self, user_id: &str, code: &str) -> Result<(), TarsError> {
        let record = self
            .store
            .get(user_id)
            .await?
            .filter(|r| r.enabled)
            .ok_or_else(not_enabled)?;
        let digits: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        if digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_digit()) {
            let secret = self.secret(user_id, &record)?;
            let step = verify(&secret, &digits, unix_now(), record.last_used_step)
                .ok_or_else(invalid_code)?;
            return if self.store.try_record_step(user_id, step).await? {
                Ok(())
            } else {
                Err(invalid_code())
            };
        }
        if self
            .store
            .try_consume_recovery_code(user_id, &hash_recovery_code(code))
            .await?
        {
            Ok(())
        } else {
            Err(invalid_code())
        }
    }

    /// New recovery codes; the old ones stop working.
    pub async fn regenerate_recovery_codes(&self, user_id: &str) -> Result<Vec<String>, TarsError> {
        let codes = generate_recovery_codes();
        self.store
            .replace_recovery_codes(
                user_id,
                codes.iter().map(|c| hash_recovery_code(c)).collect(),
            )
            .await?;
        Ok(codes)
    }

    /// Turns TOTP off and forgets the secret and the recovery codes.
    pub async fn disable(&self, user_id: &str) -> Result<(), TarsError> {
        self.store
            .replace_recovery_codes(user_id, Vec::new())
            .await?;
        self.store.delete(user_id).await
    }

    fn secret(&self, user_id: &str, record: &TotpRecord) -> Result<String, TarsError> {
        self.protector
            .unprotect(&record.protected_secret, &Self::context(user_id))
            .map_err(|_| TarsError::of(ErrorType::Unexpected))
    }
}

/// An in-memory store, for tests and one instance.
#[derive(Default)]
pub struct MemoryTotpStore {
    state: std::sync::Mutex<std::collections::HashMap<String, UserState>>,
}

/// A user's record and recovery code hashes.
type UserState = (Option<TotpRecord>, Vec<String>);

#[async_trait]
impl TotpStore for MemoryTotpStore {
    async fn get(&self, user_id: &str) -> Result<Option<TotpRecord>, TarsError> {
        Ok(self
            .state
            .lock()
            .unwrap()
            .get(user_id)
            .and_then(|s| s.0.clone()))
    }
    async fn save(&self, user_id: &str, record: TotpRecord) -> Result<(), TarsError> {
        self.state
            .lock()
            .unwrap()
            .entry(user_id.into())
            .or_default()
            .0 = Some(record);
        Ok(())
    }
    async fn delete(&self, user_id: &str) -> Result<(), TarsError> {
        self.state.lock().unwrap().remove(user_id);
        Ok(())
    }
    async fn try_record_step(&self, user_id: &str, step: u64) -> Result<bool, TarsError> {
        let mut state = self.state.lock().unwrap();
        let Some(Some(record)) = state.get_mut(user_id).map(|s| s.0.as_mut()) else {
            return Ok(false);
        };
        if record.last_used_step.is_some_and(|last| step <= last) {
            return Ok(false);
        }
        record.last_used_step = Some(step);
        Ok(true)
    }
    async fn replace_recovery_codes(
        &self,
        user_id: &str,
        hashes: Vec<String>,
    ) -> Result<(), TarsError> {
        self.state
            .lock()
            .unwrap()
            .entry(user_id.into())
            .or_default()
            .1 = hashes;
        Ok(())
    }
    async fn try_consume_recovery_code(
        &self,
        user_id: &str,
        hash: &str,
    ) -> Result<bool, TarsError> {
        let mut state = self.state.lock().unwrap();
        let Some((_, hashes)) = state.get_mut(user_id) else {
            return Ok(false);
        };
        let before = hashes.len();
        hashes.retain(|h| h != hash);
        Ok(hashes.len() < before)
    }
}
