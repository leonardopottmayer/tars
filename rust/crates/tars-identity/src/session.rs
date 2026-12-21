//! What a sign-in leaves behind: refresh tokens (rotated, with reuse detection), single-use magic link tokens and
//! revoked access tokens, each over a store the application implements, with in-memory ones for one instance. The
//! token formats and hashes are .NET's and Node's.

use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use rand_core::{OsRng, RngCore};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;

/// Errors of a store: the application's database failing.
pub type StoreError = Box<dyn std::error::Error + Send + Sync>;

fn opaque(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    OsRng.fill_bytes(&mut buffer);
    B64.encode(buffer)
}

/// The SHA-256 of a secret, as uppercase hex: how refresh and magic link secrets are stored.
pub fn hash_secret(secret: &str) -> String {
    Sha256::digest(secret.as_bytes())
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect()
}

/// What a refresh token keeps besides its owner.
#[derive(Debug, Clone, PartialEq)]
pub struct RefreshTokenPayload {
    pub subject: String,
    pub claims: Map<String, Value>,
}

/// Where refresh tokens live: by id, with the hash of their secret. Times are Unix seconds.
#[async_trait]
pub trait RefreshTokenStore: Send + Sync {
    async fn store(
        &self,
        id: &str,
        hash: &str,
        payload: RefreshTokenPayload,
        expires_at: i64,
    ) -> Result<(), StoreError>;
    /// The payload when id and hash match and the token is live, removing it (rotation).
    async fn take(&self, id: &str, hash: &str) -> Result<Option<RefreshTokenPayload>, StoreError>;
    /// The payload when id and hash match and the token is live, keeping it.
    async fn get(&self, id: &str, hash: &str) -> Result<Option<RefreshTokenPayload>, StoreError>;
    async fn revoke(&self, id: &str) -> Result<(), StoreError>;
    async fn revoke_all(&self, subject: &str) -> Result<(), StoreError>;
    /// The owner of a token already used (rotated away), so its reuse can end every session of that owner.
    async fn subject_of_used(&self, id: &str) -> Result<Option<String>, StoreError>;
}

/// A token just issued.
#[derive(Debug, Clone)]
pub struct IssuedSecret {
    pub token: String,
    /// Unix seconds.
    pub expires_at: i64,
}

/// Refresh tokens as `{id}:{secret}`.
pub struct RefreshTokens {
    store: Box<dyn RefreshTokenStore>,
    /// Seconds. 7 days.
    pub lifetime: i64,
    /// Each use gives a new token and spends the old one. On.
    pub rotation: bool,
    /// Using a spent token revokes all of its owner's tokens (a sign it was stolen). On.
    pub reuse_detection: bool,
}

impl RefreshTokens {
    pub fn new(store: impl RefreshTokenStore + 'static) -> Self {
        Self {
            store: Box::new(store),
            lifetime: 7 * 86_400,
            rotation: true,
            reuse_detection: true,
        }
    }

    pub async fn issue(
        &self,
        subject: &str,
        claims: Map<String, Value>,
    ) -> Result<IssuedSecret, StoreError> {
        let (id, secret) = (opaque(16), opaque(32));
        let expires_at = crate::unix_now() + self.lifetime;
        let payload = RefreshTokenPayload {
            subject: subject.into(),
            claims,
        };
        self.store
            .store(&id, &hash_secret(&secret), payload, expires_at)
            .await?;
        Ok(IssuedSecret {
            token: format!("{id}:{secret}"),
            expires_at,
        })
    }

    /// The payload, and whether to issue a new refresh token (rotation); `None` for a token that is not valid.
    pub async fn consume(
        &self,
        token: &str,
    ) -> Result<Option<(RefreshTokenPayload, bool)>, StoreError> {
        let Some((id, secret)) = token
            .split_once(':')
            .filter(|(id, s)| !id.is_empty() && !s.is_empty())
        else {
            return Ok(None);
        };
        let hash = hash_secret(secret);
        if !self.rotation {
            return Ok(self.store.get(id, &hash).await?.map(|p| (p, false)));
        }
        if let Some(payload) = self.store.take(id, &hash).await? {
            return Ok(Some((payload, true)));
        }
        if self.reuse_detection {
            if let Some(owner) = self.store.subject_of_used(id).await? {
                self.store.revoke_all(&owner).await?;
            }
        }
        Ok(None)
    }

    pub async fn revoke(&self, token: &str) -> Result<(), StoreError> {
        match token.split_once(':') {
            Some((id, _)) if !id.is_empty() => self.store.revoke(id).await,
            _ => Ok(()),
        }
    }
}

// ponytail: the memory stores drop expired entries when read, never sweep; a long-running process with many
// abandoned tokens should use a store over its database.

/// A live refresh token: the hash of its secret, its payload, when it expires.
type LiveToken = (String, RefreshTokenPayload, i64);

/// Refresh tokens in process memory: one instance, tests and development.
#[derive(Default)]
pub struct MemoryRefreshTokenStore {
    live: Mutex<HashMap<String, LiveToken>>,
    used: Mutex<HashMap<String, String>>,
}

impl MemoryRefreshTokenStore {
    fn find(&self, id: &str, hash: &str) -> Option<RefreshTokenPayload> {
        let mut live = self.live.lock().unwrap();
        let (stored, payload, expires_at) = live.get(id)?;
        if stored != hash {
            return None;
        }
        if *expires_at <= crate::unix_now() {
            live.remove(id);
            return None;
        }
        Some(payload.clone())
    }
}

#[async_trait]
impl RefreshTokenStore for MemoryRefreshTokenStore {
    async fn store(
        &self,
        id: &str,
        hash: &str,
        payload: RefreshTokenPayload,
        expires_at: i64,
    ) -> Result<(), StoreError> {
        self.live
            .lock()
            .unwrap()
            .insert(id.into(), (hash.into(), payload, expires_at));
        Ok(())
    }
    async fn take(&self, id: &str, hash: &str) -> Result<Option<RefreshTokenPayload>, StoreError> {
        let Some(payload) = self.find(id, hash) else {
            return Ok(None);
        };
        self.live.lock().unwrap().remove(id);
        self.used
            .lock()
            .unwrap()
            .insert(id.into(), payload.subject.clone());
        Ok(Some(payload))
    }
    async fn get(&self, id: &str, hash: &str) -> Result<Option<RefreshTokenPayload>, StoreError> {
        Ok(self.find(id, hash))
    }
    async fn revoke(&self, id: &str) -> Result<(), StoreError> {
        self.live.lock().unwrap().remove(id);
        Ok(())
    }
    async fn revoke_all(&self, subject: &str) -> Result<(), StoreError> {
        self.live
            .lock()
            .unwrap()
            .retain(|_, (_, payload, _)| payload.subject != subject);
        Ok(())
    }
    async fn subject_of_used(&self, id: &str) -> Result<Option<String>, StoreError> {
        Ok(self.used.lock().unwrap().get(id).cloned())
    }
}

/// Single-use magic link tokens, by hash.
#[async_trait]
pub trait MagicLinkStore: Send + Sync {
    async fn store(
        &self,
        hash: &str,
        payload: Map<String, Value>,
        expires_at: i64,
    ) -> Result<(), StoreError>;
    /// The payload when the token is live, removing it.
    async fn take(&self, hash: &str) -> Result<Option<Map<String, Value>>, StoreError>;
}

/// Magic link tokens: random, single use, kept only as a hash.
pub struct MagicLinks {
    store: Box<dyn MagicLinkStore>,
    /// Seconds. 15 minutes.
    pub lifetime: i64,
}

impl MagicLinks {
    pub fn new(store: impl MagicLinkStore + 'static) -> Self {
        Self {
            store: Box::new(store),
            lifetime: 900,
        }
    }

    pub async fn issue(&self, payload: Map<String, Value>) -> Result<IssuedSecret, StoreError> {
        let token = opaque(32);
        let expires_at = crate::unix_now() + self.lifetime;
        self.store
            .store(&hash_secret(&token), payload, expires_at)
            .await?;
        Ok(IssuedSecret { token, expires_at })
    }

    pub async fn consume(&self, token: &str) -> Result<Option<Map<String, Value>>, StoreError> {
        self.store.take(&hash_secret(token)).await
    }
}

/// A magic link payload and when it expires.
type LiveLink = (Map<String, Value>, i64);

#[derive(Default)]
pub struct MemoryMagicLinkStore(Mutex<HashMap<String, LiveLink>>);

#[async_trait]
impl MagicLinkStore for MemoryMagicLinkStore {
    async fn store(
        &self,
        hash: &str,
        payload: Map<String, Value>,
        expires_at: i64,
    ) -> Result<(), StoreError> {
        self.0
            .lock()
            .unwrap()
            .insert(hash.into(), (payload, expires_at));
        Ok(())
    }
    async fn take(&self, hash: &str) -> Result<Option<Map<String, Value>>, StoreError> {
        let entry = self.0.lock().unwrap().remove(hash);
        Ok(entry
            .filter(|(_, at)| *at > crate::unix_now())
            .map(|(p, _)| p))
    }
}

/// Revoked access tokens and session versions, for the service that issues the tokens; other services rely on the
/// access token's short lifetime.
#[async_trait]
pub trait RevocationStore: Send + Sync {
    /// Revokes a token until it would have expired anyway (Unix seconds).
    async fn revoke_jti(&self, jti: &str, expires_at: i64) -> Result<(), StoreError>;
    async fn is_jti_revoked(&self, jti: &str) -> Result<bool, StoreError>;
    async fn session_version(&self, subject: &str) -> Result<i64, StoreError>;
    /// Raises the session version: every token issued with an older `sv` stops working.
    async fn increment_session_version(&self, subject: &str) -> Result<i64, StoreError>;
}

#[derive(Default)]
pub struct MemoryRevocationStore {
    revoked: Mutex<HashMap<String, i64>>,
    versions: Mutex<HashMap<String, i64>>,
}

#[async_trait]
impl RevocationStore for MemoryRevocationStore {
    async fn revoke_jti(&self, jti: &str, expires_at: i64) -> Result<(), StoreError> {
        self.revoked.lock().unwrap().insert(jti.into(), expires_at);
        Ok(())
    }
    async fn is_jti_revoked(&self, jti: &str) -> Result<bool, StoreError> {
        let mut revoked = self.revoked.lock().unwrap();
        match revoked.get(jti) {
            Some(until) if *until > crate::unix_now() => Ok(true),
            Some(_) => {
                revoked.remove(jti);
                Ok(false)
            }
            None => Ok(false),
        }
    }
    async fn session_version(&self, subject: &str) -> Result<i64, StoreError> {
        Ok(self
            .versions
            .lock()
            .unwrap()
            .get(subject)
            .copied()
            .unwrap_or(0))
    }
    async fn increment_session_version(&self, subject: &str) -> Result<i64, StoreError> {
        let mut versions = self.versions.lock().unwrap();
        let next = versions.get(subject).copied().unwrap_or(0) + 1;
        versions.insert(subject.into(), next);
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn refresh_tokens_rotate_and_a_reuse_ends_every_session() {
        let tokens = RefreshTokens::new(MemoryRefreshTokenStore::default());
        let first = tokens.issue("ana", Map::new()).await.unwrap();
        let other = tokens.issue("ana", Map::new()).await.unwrap();
        let (payload, rotate) = tokens.consume(&first.token).await.unwrap().unwrap();
        assert_eq!((payload.subject.as_str(), rotate), ("ana", true));
        assert!(
            tokens.consume(&first.token).await.unwrap().is_none(),
            "spent"
        );
        assert!(
            tokens.consume(&other.token).await.unwrap().is_none(),
            "the reuse revoked the owner's tokens"
        );
        assert!(tokens.consume("nope").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn magic_links_are_single_use() {
        let links = MagicLinks::new(MemoryMagicLinkStore::default());
        let issued = links.issue(Map::new()).await.unwrap();
        assert!(links.consume(&issued.token).await.unwrap().is_some());
        assert!(links.consume(&issued.token).await.unwrap().is_none());
    }

    #[test]
    fn secrets_hash_as_dotnet_does() {
        assert_eq!(
            hash_secret("abc"),
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"
        );
    }
}
