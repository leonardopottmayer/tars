//! Permissions as spec/permissions.md says: keys `module.resource.action`, grant patterns (`finances.*`, `*`), and a
//! subject's effective permissions = its roles' patterns ∪ direct allows − direct denies, a deny winning over any
//! allow. Grants never travel in the token: each check resolves them from the subject through a [`GrantStore`].

use async_trait::async_trait;
use std::sync::Arc;
use tars_core::{ErrorType, TarsError, codes};

/// Whether `key` can be declared: exactly three non-blank segments, no `*`.
pub fn is_permission_key(key: &str) -> bool {
    let segments: Vec<&str> = key.split('.').collect();
    segments.len() == 3
        && segments
            .iter()
            .all(|s| !s.trim().is_empty() && !s.contains('*'))
}

/// Whether a grant pattern covers a key: exact, `*`, or a prefix ending in `.*` (at any depth). Case-sensitive.
pub fn covers(pattern: &str, key: &str) -> bool {
    pattern == "*"
        || pattern == key
        || pattern
            .strip_suffix('*')
            .is_some_and(|prefix| prefix.ends_with('.') && key.starts_with(prefix))
}

/// A subject's grants: the patterns of its roles, its direct allows and its direct denies.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Grants {
    pub roles: Vec<String>,
    pub allow: Vec<String>,
    pub deny: Vec<String>,
}

impl Grants {
    /// Some allow (from a role or direct) covers the key and no deny does.
    pub fn is_granted(&self, key: &str) -> bool {
        let allowed = self.roles.iter().chain(&self.allow).any(|p| covers(p, key));
        allowed && !self.deny.iter().any(|p| covers(p, key))
    }
}

/// Where a subject's grants come from: the application's roles and assignments.
#[async_trait]
pub trait GrantStore: Send + Sync {
    async fn grants(&self, subject: &str) -> Result<Grants, TarsError>;
}

/// The check endpoints call. Cheap to clone.
#[derive(Clone)]
pub struct Authorizer {
    store: Arc<dyn GrantStore>,
}

impl Authorizer {
    pub fn new(store: Arc<dyn GrantStore>) -> Self {
        Self { store }
    }

    pub async fn is_granted(&self, subject: &str, key: &str) -> Result<bool, TarsError> {
        Ok(self.store.grants(subject).await?.is_granted(key))
    }

    /// `Ok` when granted, else 403 `Tars.PermissionDenied`.
    pub async fn require(&self, subject: &str, key: &str) -> Result<(), TarsError> {
        if self.is_granted(subject, key).await? {
            Ok(())
        } else {
            Err(TarsError::new(
                ErrorType::Forbidden,
                codes::PERMISSION_DENIED,
                format!("The permission '{key}' is required."),
            ))
        }
    }
}

/// Grants held in memory, by subject: for tests and fixed setups.
#[derive(Debug, Default, Clone)]
pub struct MemoryGrantStore(pub std::collections::HashMap<String, Grants>);

#[async_trait]
impl GrantStore for MemoryGrantStore {
    async fn grants(&self, subject: &str) -> Result<Grants, TarsError> {
        Ok(self.0.get(subject).cloned().unwrap_or_default())
    }
}
