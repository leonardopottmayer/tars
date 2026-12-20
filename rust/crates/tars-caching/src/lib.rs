//! The cache every Tars family and application uses, whatever the store behind it. Values are JSON and keys
//! `{prefix}{separator}{key}` (`tars-cache:key` by default): the same entries as the .NET and Node packages, so the
//! three can share one Redis.

use async_trait::async_trait;
use serde::{Serialize, de::DeserializeOwned};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A failure of the store (connection, protocol) or of a value that is not what the caller expected.
#[derive(Debug, thiserror::Error)]
pub enum CacheError {
    #[error("cache key cannot be empty")]
    EmptyKey,
    #[error("cache key '{0}' does not hold an integer")]
    NotAnInteger(String),
    #[error("cache value could not be (de)serialized: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("cache backend failed: {0}")]
    Backend(Box<dyn std::error::Error + Send + Sync>),
}

pub type Result<T> = std::result::Result<T, CacheError>;

/// Where entries live, as strings. A backend only moves strings; [`Cache`] builds keys and (de)serializes.
#[async_trait]
pub trait CacheBackend: Send + Sync {
    async fn get(&self, key: &str) -> Result<Option<String>>;
    async fn set(&self, key: &str, value: &str, ttl: Option<Duration>) -> Result<()>;
    /// Atomic: stores only when the key is absent (or expired), and says whether it did.
    async fn set_if_absent(&self, key: &str, value: &str, ttl: Option<Duration>) -> Result<bool>;
    /// Atomic: adds one to the integer under the key (1 when absent, created with the ttl) and returns it.
    async fn increment(&self, key: &str, ttl: Option<Duration>) -> Result<i64>;
    async fn delete(&self, key: &str) -> Result<()>;
}

/// Key prefix, separator and default expiry.
#[derive(Debug, Clone)]
pub struct CacheOptions {
    /// Default `tars-cache`, as in .NET (`CachingOptions.KeyPrefix`).
    pub key_prefix: String,
    /// Default `:`.
    pub key_separator: String,
    /// Applied when an entry gives none. `None`: such entries never expire.
    pub default_ttl: Option<Duration>,
}

impl Default for CacheOptions {
    fn default() -> Self {
        Self {
            key_prefix: "tars-cache".into(),
            key_separator: ":".into(),
            default_ttl: None,
        }
    }
}

/// The cache: JSON values over a [`CacheBackend`]. Cheap to clone.
#[derive(Clone)]
pub struct Cache {
    backend: Arc<dyn CacheBackend>,
    options: Arc<CacheOptions>,
}

impl Cache {
    pub fn new(backend: Arc<dyn CacheBackend>, options: CacheOptions) -> Self {
        Self {
            backend,
            options: Arc::new(options),
        }
    }

    /// An in-process cache, for one instance, tests and development.
    pub fn memory() -> Self {
        Self::new(Arc::new(MemoryBackend::default()), CacheOptions::default())
    }

    fn key(&self, key: &str) -> Result<String> {
        if key.trim().is_empty() {
            return Err(CacheError::EmptyKey);
        }
        Ok(format!(
            "{}{}{}",
            self.options.key_prefix, self.options.key_separator, key
        ))
    }

    fn ttl(&self, ttl: Option<Duration>) -> Option<Duration> {
        ttl.or(self.options.default_ttl)
    }

    pub async fn get<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        match self.backend.get(&self.key(key)?).await? {
            Some(raw) => Ok(Some(serde_json::from_str(&raw)?)),
            None => Ok(None),
        }
    }

    pub async fn set<T: Serialize + ?Sized>(
        &self,
        key: &str,
        value: &T,
        ttl: Option<Duration>,
    ) -> Result<()> {
        self.backend
            .set(
                &self.key(key)?,
                &serde_json::to_string(value)?,
                self.ttl(ttl),
            )
            .await
    }

    /// Stores the value only when the key holds nothing, atomically: of two concurrent calls, one wins.
    pub async fn set_if_absent<T: Serialize + ?Sized>(
        &self,
        key: &str,
        value: &T,
        ttl: Option<Duration>,
    ) -> Result<bool> {
        self.backend
            .set_if_absent(
                &self.key(key)?,
                &serde_json::to_string(value)?,
                self.ttl(ttl),
            )
            .await
    }

    /// Adds one to the counter under the key, atomically: 1 creates it with the expiry; later calls keep it.
    pub async fn increment(&self, key: &str, ttl: Option<Duration>) -> Result<i64> {
        self.backend.increment(&self.key(key)?, self.ttl(ttl)).await
    }

    pub async fn delete(&self, key: &str) -> Result<()> {
        self.backend.delete(&self.key(key)?).await
    }

    pub async fn has(&self, key: &str) -> Result<bool> {
        Ok(self.backend.get(&self.key(key)?).await?.is_some())
    }

    /// The cached value, or the factory's result, cached.
    // ponytail: no single-flight; concurrent misses each run the factory. Add a per-key lock if a factory is costly.
    pub async fn get_or_set<T, F, Fut>(
        &self,
        key: &str,
        ttl: Option<Duration>,
        factory: F,
    ) -> Result<T>
    where
        T: Serialize + DeserializeOwned,
        F: FnOnce() -> Fut,
        Fut: Future<Output = T>,
    {
        if let Some(value) = self.get(key).await? {
            return Ok(value);
        }
        let value = factory().await;
        self.set(key, &value, ttl).await?;
        Ok(value)
    }
}

/// In-process backend: a map with expiry checked on read.
#[derive(Default)]
pub struct MemoryBackend {
    entries: Mutex<HashMap<String, (String, Option<Instant>)>>,
}

impl MemoryBackend {
    fn live(entries: &mut HashMap<String, (String, Option<Instant>)>, key: &str) -> Option<String> {
        match entries.get(key) {
            Some((_, Some(at))) if *at <= Instant::now() => {
                entries.remove(key);
                None
            }
            Some((value, _)) => Some(value.clone()),
            None => None,
        }
    }
}

#[async_trait]
impl CacheBackend for MemoryBackend {
    async fn get(&self, key: &str) -> Result<Option<String>> {
        Ok(Self::live(&mut self.entries.lock().unwrap(), key))
    }

    async fn set(&self, key: &str, value: &str, ttl: Option<Duration>) -> Result<()> {
        self.entries
            .lock()
            .unwrap()
            .insert(key.into(), (value.into(), ttl.map(|t| Instant::now() + t)));
        Ok(())
    }

    async fn set_if_absent(&self, key: &str, value: &str, ttl: Option<Duration>) -> Result<bool> {
        let mut entries = self.entries.lock().unwrap();
        if Self::live(&mut entries, key).is_some() {
            return Ok(false);
        }
        entries.insert(key.into(), (value.into(), ttl.map(|t| Instant::now() + t)));
        Ok(true)
    }

    async fn increment(&self, key: &str, ttl: Option<Duration>) -> Result<i64> {
        let mut entries = self.entries.lock().unwrap();
        let next = match Self::live(&mut entries, key) {
            None => {
                entries.insert(key.into(), ("1".into(), ttl.map(|t| Instant::now() + t)));
                return Ok(1);
            }
            Some(current) => {
                current
                    .parse::<i64>()
                    .map_err(|_| CacheError::NotAnInteger(key.into()))?
                    + 1
            }
        };
        entries.get_mut(key).unwrap().0 = next.to_string();
        Ok(next)
    }

    async fn delete(&self, key: &str) -> Result<()> {
        self.entries.lock().unwrap().remove(key);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn memory_cache_behaves() {
        let cache = Cache::memory();
        assert_eq!(cache.get::<String>("a").await.unwrap(), None);
        cache.set("a", "x", None).await.unwrap();
        assert_eq!(
            cache.get::<String>("a").await.unwrap().as_deref(),
            Some("x")
        );
        assert!(!cache.set_if_absent("a", "y", None).await.unwrap());
        assert!(
            cache
                .set_if_absent("b", &1, Some(Duration::from_millis(20)))
                .await
                .unwrap()
        );
        assert_eq!(cache.increment("n", None).await.unwrap(), 1);
        assert_eq!(cache.increment("n", None).await.unwrap(), 2);
        assert_eq!(cache.get::<i64>("n").await.unwrap(), Some(2));
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(!cache.has("b").await.unwrap());
        cache.delete("a").await.unwrap();
        assert!(!cache.has("a").await.unwrap());
        assert_eq!(
            cache.get_or_set("g", None, || async { 7 }).await.unwrap(),
            7
        );
        assert_eq!(
            cache.get_or_set("g", None, || async { 8 }).await.unwrap(),
            7
        );
        assert!(matches!(
            cache.get::<i64>(" ").await,
            Err(CacheError::EmptyKey)
        ));
    }
}
