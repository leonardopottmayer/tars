//! Passkeys (spec/passkeys.md). [`PasskeyService`] opens and finishes the two WebAuthn ceremonies and keeps the
//! rules that are not cryptography: single-use, expiring ceremonies; one credential id across all users; the user
//! handle owning the credential; the signature counter. The WebAuthn checks are a [`PasskeyEngine`]'s
//! (`tars-passkeys-rustcrypto`); storage is the application's ([`PasskeyCredentialStore`]).

use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Duration, Utc};
use rand::RngCore;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tars_core::{ErrorType, TarsError};

/// The error codes of spec/passkeys.md.
pub const CEREMONY_NOT_FOUND: &str = "Tars.Passkey.CeremonyNotFound";
pub const VERIFICATION_FAILED: &str = "Tars.Passkey.VerificationFailed";
pub const UNKNOWN_CREDENTIAL: &str = "Tars.Passkey.UnknownCredential";
pub const CREDENTIAL_EXISTS: &str = "Tars.Passkey.CredentialExists";

/// The relying party. Checked by [`PasskeysOptions::validate`], which the service and engines call.
#[derive(Debug, Clone)]
pub struct PasskeysOptions {
    /// The domain the passkeys belong to (`localhost`, `example.com`).
    pub rp_id: String,
    /// The name the device shows.
    pub rp_name: String,
    /// Full origins accepted in responses (`https://example.com`).
    pub origins: Vec<String>,
    /// How long an open ceremony waits. 5 minutes.
    pub ceremony_lifetime: Duration,
    /// The timeout sent to the browser. 60 s.
    pub timeout: Duration,
}

impl PasskeysOptions {
    pub fn new(rp_id: impl Into<String>, rp_name: impl Into<String>, origins: Vec<String>) -> Self {
        Self {
            rp_id: rp_id.into(),
            rp_name: rp_name.into(),
            origins,
            ceremony_lifetime: Duration::minutes(5),
            timeout: Duration::seconds(60),
        }
    }

    /// Refuses a misconfiguration, so it stops the app at startup.
    pub fn validate(&self) -> Result<(), String> {
        if self.rp_id.trim().is_empty() {
            return Err("Passkeys need an rp_id.".into());
        }
        if self.rp_name.trim().is_empty() {
            return Err("Passkeys need an rp_name.".into());
        }
        if self.origins.is_empty() {
            return Err("Passkeys need at least one origin.".into());
        }
        for origin in &self.origins {
            let ok = ["http://", "https://"].iter().any(|s| {
                origin
                    .strip_prefix(s)
                    .is_some_and(|host| !host.is_empty() && !host.contains('/'))
            });
            if !ok {
                return Err(format!(
                    "The passkey origin '{origin}' is not an absolute http(s) origin."
                ));
            }
        }
        if self.ceremony_lifetime <= Duration::zero() || self.timeout <= Duration::zero() {
            return Err("The passkey ceremony lifetime and timeout must be positive.".into());
        }
        Ok(())
    }
}

/// The account a passkey is created for. `handle` is opaque bytes, never an e-mail or a name.
#[derive(Debug, Clone)]
pub struct PasskeyUser {
    pub handle: Vec<u8>,
    pub name: String,
    pub display_name: String,
}

/// An open ceremony: send `options_json` to the browser and keep `ceremony_id` for the answer.
#[derive(Debug, Clone)]
pub struct PasskeyCeremony {
    pub ceremony_id: String,
    /// WebAuthn Level 3 options JSON, for `PublicKeyCredential.parse...OptionsFromJSON`.
    pub options_json: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CeremonyKind {
    Registration,
    SignIn,
}

/// What a ceremony store keeps between the two round trips.
#[derive(Debug, Clone)]
pub struct PasskeyChallenge {
    pub kind: CeremonyKind,
    pub options_json: String,
    /// The account being registered; `None` for a sign-in.
    pub user_handle: Option<Vec<u8>>,
}

/// A credential the engine verified at registration. `public_key` is the COSE key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PasskeyRegistration {
    pub credential_id: Vec<u8>,
    pub public_key: Vec<u8>,
    pub sign_count: u32,
    pub transports: Vec<String>,
    pub aaguid: Option<String>,
    pub backup_eligible: bool,
    pub backed_up: bool,
}

/// A sign-in the engine verified.
#[derive(Debug, Clone)]
pub struct PasskeyAssertion {
    pub credential_id: Vec<u8>,
    pub user_handle: Vec<u8>,
    pub sign_count: u32,
    pub backed_up: bool,
}

/// A passkey as the application stores it.
#[derive(Debug, Clone)]
pub struct StoredPasskey {
    pub registration: PasskeyRegistration,
    pub user_handle: Vec<u8>,
    /// The user's label for it ("iPhone").
    pub name: String,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

/// Who signed in. Turning it into tokens (with `amr: ["hwk"]`) is the application's job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PasskeySignIn {
    pub user_handle: Vec<u8>,
    pub credential_id: Vec<u8>,
}

/// A response that is malformed or fails a WebAuthn check.
#[derive(Debug, Clone, thiserror::Error)]
#[error("{0}")]
pub struct PasskeyVerificationError(pub String);

/// The WebAuthn parsing and cryptography. Options are WebAuthn Level 3 JSON.
pub trait PasskeyEngine: Send + Sync {
    fn create_registration_options(&self, user: &PasskeyUser, exclude: &[Vec<u8>]) -> String;
    fn verify_registration(
        &self,
        options_json: &str,
        response_json: &str,
    ) -> Result<PasskeyRegistration, PasskeyVerificationError>;
    fn create_sign_in_options(&self) -> String;
    fn verify_sign_in(
        &self,
        options_json: &str,
        response_json: &str,
        credential: &StoredPasskey,
    ) -> Result<PasskeyAssertion, PasskeyVerificationError>;
}

/// Where the application keeps its users' passkeys.
#[async_trait]
pub trait PasskeyCredentialStore: Send + Sync {
    async fn find(&self, credential_id: &[u8]) -> Result<Option<StoredPasskey>, TarsError>;
    async fn list(&self, user_handle: &[u8]) -> Result<Vec<StoredPasskey>, TarsError>;
    async fn add(&self, passkey: StoredPasskey) -> Result<(), TarsError>;
    async fn record_use(
        &self,
        credential_id: &[u8],
        sign_count: u32,
        backed_up: bool,
        used_at: DateTime<Utc>,
    ) -> Result<(), TarsError>;
}

/// Keeps an open ceremony between its two round trips.
#[async_trait]
pub trait PasskeyCeremonyStore: Send + Sync {
    async fn store(
        &self,
        ceremony_id: &str,
        challenge: PasskeyChallenge,
        expires_at: DateTime<Utc>,
    );
    /// Removes and returns the ceremony; `None` when it is unknown, already used or expired.
    async fn take(&self, ceremony_id: &str) -> Option<PasskeyChallenge>;
}

/// Ceremonies in process memory: fine for one instance. Several instances need a shared store.
#[derive(Default)]
pub struct MemoryPasskeyCeremonyStore {
    open: Mutex<HashMap<String, (PasskeyChallenge, DateTime<Utc>)>>,
}

#[async_trait]
impl PasskeyCeremonyStore for MemoryPasskeyCeremonyStore {
    async fn store(
        &self,
        ceremony_id: &str,
        challenge: PasskeyChallenge,
        expires_at: DateTime<Utc>,
    ) {
        let mut open = self.open.lock().unwrap();
        let now = Utc::now();
        open.retain(|_, (_, at)| *at > now);
        open.insert(ceremony_id.into(), (challenge, expires_at));
    }

    async fn take(&self, ceremony_id: &str) -> Option<PasskeyChallenge> {
        let (challenge, at) = self.open.lock().unwrap().remove(ceremony_id)?;
        (at > Utc::now()).then_some(challenge)
    }
}

/// A counter above zero must go up; synced passkeys always send zero, so zero after zero passes.
pub fn counter_moved_on(stored: u32, received: u32) -> bool {
    (stored == 0 && received == 0) || received > stored
}

fn ceremony_not_found() -> TarsError {
    TarsError::new(
        ErrorType::Validation,
        CEREMONY_NOT_FOUND,
        "The passkey ceremony is unknown, already used or expired.",
    )
}
fn verification_failed() -> TarsError {
    TarsError::unauthorized(
        VERIFICATION_FAILED,
        "The passkey response could not be verified.",
    )
}

/// The credential id of a WebAuthn response JSON (`rawId`).
fn credential_id_of(response_json: &str) -> Option<Vec<u8>> {
    let value: serde_json::Value = serde_json::from_str(response_json).ok()?;
    URL_SAFE_NO_PAD
        .decode(value.get("rawId")?.as_str()?)
        .ok()
        .filter(|id| !id.is_empty())
}

/// The two WebAuthn ceremonies, each in two round trips. Failures are `Tars.Passkey.*` errors.
pub struct PasskeyService {
    engine: Arc<dyn PasskeyEngine>,
    credentials: Arc<dyn PasskeyCredentialStore>,
    ceremonies: Arc<dyn PasskeyCeremonyStore>,
    options: PasskeysOptions,
}

impl PasskeyService {
    pub fn new(
        engine: Arc<dyn PasskeyEngine>,
        credentials: Arc<dyn PasskeyCredentialStore>,
        ceremonies: Arc<dyn PasskeyCeremonyStore>,
        options: PasskeysOptions,
    ) -> Result<Self, String> {
        options.validate()?;
        Ok(Self {
            engine,
            credentials,
            ceremonies,
            options,
        })
    }

    async fn open(&self, challenge: PasskeyChallenge) -> PasskeyCeremony {
        let mut id = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut id);
        let ceremony_id = URL_SAFE_NO_PAD.encode(id);
        let options_json = challenge.options_json.clone();
        self.ceremonies
            .store(
                &ceremony_id,
                challenge,
                Utc::now() + self.options.ceremony_lifetime,
            )
            .await;
        PasskeyCeremony {
            ceremony_id,
            options_json,
        }
    }

    pub async fn begin_registration(
        &self,
        user: &PasskeyUser,
    ) -> Result<PasskeyCeremony, TarsError> {
        let existing: Vec<Vec<u8>> = self
            .credentials
            .list(&user.handle)
            .await?
            .into_iter()
            .map(|p| p.registration.credential_id)
            .collect();
        let options_json = self.engine.create_registration_options(user, &existing);
        Ok(self
            .open(PasskeyChallenge {
                kind: CeremonyKind::Registration,
                options_json,
                user_handle: Some(user.handle.clone()),
            })
            .await)
    }

    pub async fn finish_registration(
        &self,
        ceremony_id: &str,
        response_json: &str,
        name: &str,
    ) -> Result<StoredPasskey, TarsError> {
        let challenge = self.ceremonies.take(ceremony_id).await;
        let Some(PasskeyChallenge {
            kind: CeremonyKind::Registration,
            options_json,
            user_handle: Some(user_handle),
        }) = challenge
        else {
            return Err(ceremony_not_found());
        };
        let registration = self
            .engine
            .verify_registration(&options_json, response_json)
            .map_err(|_| verification_failed())?;
        if self
            .credentials
            .find(&registration.credential_id)
            .await?
            .is_some()
        {
            return Err(TarsError::conflict(
                CREDENTIAL_EXISTS,
                "The passkey is already registered.",
            ));
        }
        let passkey = StoredPasskey {
            registration,
            user_handle,
            name: name.into(),
            created_at: Utc::now(),
            last_used_at: None,
        };
        self.credentials.add(passkey.clone()).await?;
        Ok(passkey)
    }

    pub async fn begin_sign_in(&self) -> PasskeyCeremony {
        let options_json = self.engine.create_sign_in_options();
        self.open(PasskeyChallenge {
            kind: CeremonyKind::SignIn,
            options_json,
            user_handle: None,
        })
        .await
    }

    pub async fn finish_sign_in(
        &self,
        ceremony_id: &str,
        response_json: &str,
    ) -> Result<PasskeySignIn, TarsError> {
        let Some(PasskeyChallenge {
            kind: CeremonyKind::SignIn,
            options_json,
            ..
        }) = self.ceremonies.take(ceremony_id).await
        else {
            return Err(ceremony_not_found());
        };
        let credential_id = credential_id_of(response_json).ok_or_else(verification_failed)?;
        let Some(stored) = self.credentials.find(&credential_id).await? else {
            return Err(TarsError::unauthorized(
                UNKNOWN_CREDENTIAL,
                "The passkey is not registered.",
            ));
        };
        let assertion = self
            .engine
            .verify_sign_in(&options_json, response_json, &stored)
            .map_err(|_| verification_failed())?;
        if assertion.user_handle != stored.user_handle
            || !counter_moved_on(stored.registration.sign_count, assertion.sign_count)
        {
            return Err(verification_failed());
        }
        self.credentials
            .record_use(
                &credential_id,
                assertion.sign_count,
                assertion.backed_up,
                Utc::now(),
            )
            .await?;
        Ok(PasskeySignIn {
            user_handle: stored.user_handle,
            credential_id,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counter_rule() {
        assert!(counter_moved_on(0, 0));
        assert!(counter_moved_on(5, 6));
        assert!(!counter_moved_on(5, 5));
        assert!(!counter_moved_on(5, 0));
    }

    #[test]
    fn options_are_checked() {
        let ok = PasskeysOptions::new("example.com", "Example", vec!["https://example.com".into()]);
        assert!(ok.validate().is_ok());
        let bad = PasskeysOptions::new("example.com", "Example", vec!["example.com".into()]);
        assert!(bad.validate().is_err());
    }

    #[tokio::test]
    async fn a_ceremony_is_single_use() {
        let store = MemoryPasskeyCeremonyStore::default();
        let challenge = PasskeyChallenge {
            kind: CeremonyKind::SignIn,
            options_json: "{}".into(),
            user_handle: None,
        };
        store
            .store("a", challenge.clone(), Utc::now() + Duration::minutes(1))
            .await;
        assert!(store.take("a").await.is_some());
        assert!(store.take("a").await.is_none());
        store
            .store("b", challenge, Utc::now() - Duration::seconds(1))
            .await;
        assert!(store.take("b").await.is_none(), "expired");
    }
}
