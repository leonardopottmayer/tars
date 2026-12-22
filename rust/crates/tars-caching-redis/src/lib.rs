//! The Redis backend of tars-caching: plain `GET`/`SET`, `SET NX PX` and an `INCR` that sets the expiry of a new
//! counter in the same step, so .NET, Node and Rust read and count the same entries.

use async_trait::async_trait;
use redis::aio::ConnectionManager;
use std::time::Duration;
use tars_caching::{Cache, CacheBackend, CacheError, CacheOptions, Result};

/// A backend over a [`ConnectionManager`] (reconnects by itself), which the application builds and shares.
#[derive(Clone)]
pub struct RedisBackend {
    connection: ConnectionManager,
}

const INCREMENT: &str = "local n = redis.call('INCR', KEYS[1]) if n == 1 and ARGV[1] ~= '' then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return n";

fn failed(e: redis::RedisError) -> CacheError {
    CacheError::Backend(Box::new(e))
}

fn millis(ttl: Duration) -> u64 {
    (ttl.as_millis() as u64).max(1)
}

impl RedisBackend {
    pub fn new(connection: ConnectionManager) -> Self {
        Self { connection }
    }

    /// Connects to `url` (`redis://host:6379`).
    pub async fn connect(url: &str) -> Result<Self> {
        let client = redis::Client::open(url).map_err(failed)?;
        Ok(Self::new(
            ConnectionManager::new(client).await.map_err(failed)?,
        ))
    }

    /// A readiness check for tars-health: `PING`.
    pub async fn ping(&self) -> Result<()> {
        redis::cmd("PING")
            .query_async::<String>(&mut self.connection.clone())
            .await
            .map(drop)
            .map_err(failed)
    }

    /// A [`Cache`] over this backend.
    pub fn cache(self, options: CacheOptions) -> Cache {
        Cache::new(std::sync::Arc::new(self), options)
    }
}

#[async_trait]
impl CacheBackend for RedisBackend {
    async fn get(&self, key: &str) -> Result<Option<String>> {
        redis::cmd("GET")
            .arg(key)
            .query_async(&mut self.connection.clone())
            .await
            .map_err(failed)
    }

    async fn set(&self, key: &str, value: &str, ttl: Option<Duration>) -> Result<()> {
        let mut cmd = redis::cmd("SET");
        cmd.arg(key).arg(value);
        if let Some(ttl) = ttl {
            cmd.arg("PX").arg(millis(ttl));
        }
        cmd.query_async::<()>(&mut self.connection.clone())
            .await
            .map_err(failed)
    }

    async fn set_if_absent(&self, key: &str, value: &str, ttl: Option<Duration>) -> Result<bool> {
        let mut cmd = redis::cmd("SET");
        cmd.arg(key).arg(value).arg("NX");
        if let Some(ttl) = ttl {
            cmd.arg("PX").arg(millis(ttl));
        }
        let reply: Option<String> = cmd
            .query_async(&mut self.connection.clone())
            .await
            .map_err(failed)?;
        Ok(reply.is_some())
    }

    async fn increment(&self, key: &str, ttl: Option<Duration>) -> Result<i64> {
        redis::Script::new(INCREMENT)
            .key(key)
            .arg(ttl.map(|t| millis(t).to_string()).unwrap_or_default())
            .invoke_async(&mut self.connection.clone())
            .await
            .map_err(|e| match e.kind() {
                redis::ErrorKind::ResponseError => CacheError::NotAnInteger(key.into()),
                _ => failed(e),
            })
    }

    async fn delete(&self, key: &str) -> Result<()> {
        redis::cmd("DEL")
            .arg(key)
            .query_async::<()>(&mut self.connection.clone())
            .await
            .map_err(failed)
    }
}
