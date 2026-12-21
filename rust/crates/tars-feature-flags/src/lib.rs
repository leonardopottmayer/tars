//! Global switches that turn a module or a capability off for everyone. Each module declares its flags in code; an
//! administrator stores overrides; [`FeatureFlags`] answers whether a flag is on (a flag is off whenever an ancestor
//! is). Code reads flags through a [`FeatureClient`]: [`FeatureFlags`] itself, or OpenFeature through
//! `tars-feature-flags-openfeature`. Per-user rules belong to authorization, not here.

use async_trait::async_trait;
use axum::body::Body;
use axum::http::Request;
use axum::response::{IntoResponse, Response};
use futures::future::BoxFuture;
use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;
use tars_caching::Cache;
use tars_core::{TarsError, codes};
use tars_http::HttpError;
use tower::{Layer, Service};

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// A flag as declared in code by the module that owns it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeatureFlagDefinition {
    /// Unique key, for example `finances.import`.
    pub key: String,
    /// The state while no override is stored.
    pub default_on: bool,
    /// Key of the parent flag: a flag is off whenever its parent is off.
    pub parent: Option<String>,
}

impl FeatureFlagDefinition {
    /// A flag on by default, without parent.
    pub fn new(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            default_on: true,
            parent: None,
        }
    }

    /// Off until an override turns it on.
    pub fn default_off(mut self) -> Self {
        self.default_on = false;
        self
    }

    pub fn child_of(mut self, parent: impl Into<String>) -> Self {
        self.parent = Some(parent.into());
        self
    }
}

/// Every declared flag, checked when the catalog is built.
#[derive(Debug, Clone)]
pub struct FeatureFlagCatalog {
    definitions: Vec<FeatureFlagDefinition>,
    by_key: HashMap<String, usize>,
}

impl FeatureFlagCatalog {
    /// Builds the catalog from the flags each module declares, and refuses blank or duplicate keys, unknown parents
    /// and parent cycles: a typo stops the application at startup.
    pub fn new(
        modules: impl IntoIterator<Item = Vec<FeatureFlagDefinition>>,
    ) -> Result<Self, String> {
        let definitions: Vec<_> = modules.into_iter().flatten().collect();
        let mut by_key = HashMap::new();
        for (i, d) in definitions.iter().enumerate() {
            if d.key.trim().is_empty() {
                return Err("A feature flag has a blank key.".into());
            }
            if by_key.insert(d.key.clone(), i).is_some() {
                return Err(format!("Feature flag '{}' is declared twice.", d.key));
            }
        }
        for d in &definitions {
            let mut seen = HashSet::from([d.key.as_str()]);
            let mut parent = d.parent.as_deref();
            while let Some(p) = parent {
                let Some(&i) = by_key.get(p) else {
                    return Err(format!(
                        "Feature flag '{}' has an unknown parent '{p}'.",
                        d.key
                    ));
                };
                if !seen.insert(p) {
                    return Err(format!("Feature flag '{}' is in a parent cycle.", d.key));
                }
                parent = definitions[i].parent.as_deref();
            }
        }
        Ok(Self {
            definitions,
            by_key,
        })
    }

    pub fn definitions(&self) -> &[FeatureFlagDefinition] {
        &self.definitions
    }

    pub fn find(&self, key: &str) -> Option<&FeatureFlagDefinition> {
        self.by_key.get(key).map(|&i| &self.definitions[i])
    }
}

/// Reads the overrides an administrator stored. Writing them is the application's job; call
/// [`FeatureFlags::invalidate`] after.
#[async_trait]
pub trait FeatureFlagStore: Send + Sync {
    async fn overrides(&self) -> Result<HashMap<String, bool>, BoxError>;
}

/// Overrides in memory, for tests and for applications that switch flags only in code.
#[derive(Debug, Default)]
pub struct MemoryFeatureFlagStore(Mutex<HashMap<String, bool>>);

impl MemoryFeatureFlagStore {
    /// Stores an override, or removes it with `None`.
    pub fn set(&self, key: &str, enabled: Option<bool>) {
        let mut map = self.0.lock().unwrap();
        match enabled {
            Some(on) => map.insert(key.to_owned(), on),
            None => map.remove(key),
        };
    }
}

#[async_trait]
impl FeatureFlagStore for MemoryFeatureFlagStore {
    async fn overrides(&self) -> Result<HashMap<String, bool>, BoxError> {
        Ok(self.0.lock().unwrap().clone())
    }
}

/// Why a flag has its value, in OpenFeature's words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// A stored override.
    Static,
    /// The declared default.
    Default,
    /// On by itself, but an ancestor is off.
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeatureFlagState {
    pub definition: FeatureFlagDefinition,
    /// The stored override, or `None` when the default applies.
    pub override_value: Option<bool>,
    /// The override (or default), with every ancestor on.
    pub enabled: bool,
}

impl FeatureFlagState {
    pub fn reason(&self) -> Reason {
        let own = self.override_value.unwrap_or(self.definition.default_on);
        match (own && !self.enabled, self.override_value) {
            (true, _) => Reason::Disabled,
            (false, None) => Reason::Default,
            (false, Some(_)) => Reason::Static,
        }
    }
}

const CACHE_KEY: &str = "feature-flags:overrides";

/// The flags' administration side, and a [`FeatureClient`] for code that doesn't go through OpenFeature.
#[derive(Clone)]
pub struct FeatureFlags {
    catalog: Arc<FeatureFlagCatalog>,
    store: Arc<dyn FeatureFlagStore>,
    cache: Cache,
    ttl: Duration,
}

impl FeatureFlags {
    /// Overrides cached in this process for 5 minutes; see [`FeatureFlags::with_cache`].
    pub fn new(catalog: FeatureFlagCatalog, store: Arc<dyn FeatureFlagStore>) -> Self {
        Self {
            catalog: Arc::new(catalog),
            store,
            cache: Cache::memory(),
            ttl: Duration::from_secs(300),
        }
    }

    /// Where and how long the overrides are cached. A shared cache (Redis) makes [`FeatureFlags::invalidate`]
    /// reach every instance.
    pub fn with_cache(mut self, cache: Cache, ttl: Duration) -> Self {
        self.cache = cache;
        self.ttl = ttl;
        self
    }

    async fn overrides(&self) -> Result<HashMap<String, bool>, BoxError> {
        if let Some(stored) = self.cache.get(CACHE_KEY).await? {
            return Ok(stored);
        }
        let stored = self.store.overrides().await?;
        self.cache.set(CACHE_KEY, &stored, Some(self.ttl)).await?;
        Ok(stored)
    }

    fn state(
        &self,
        definition: &FeatureFlagDefinition,
        stored: &HashMap<String, bool>,
    ) -> FeatureFlagState {
        let mut enabled = true;
        let mut d = Some(definition);
        while let Some(def) = d {
            enabled &= stored.get(&def.key).copied().unwrap_or(def.default_on);
            d = def.parent.as_deref().and_then(|p| self.catalog.find(p));
        }
        FeatureFlagState {
            definition: definition.clone(),
            override_value: stored.get(&definition.key).copied(),
            enabled,
        }
    }

    /// The state of every declared flag, in declaration order.
    pub async fn all(&self) -> Result<Vec<FeatureFlagState>, BoxError> {
        let stored = self.overrides().await?;
        Ok(self
            .catalog
            .definitions()
            .iter()
            .map(|d| self.state(d, &stored))
            .collect())
    }

    /// The state of one flag, or `None` when it isn't declared.
    pub async fn get(&self, key: &str) -> Result<Option<FeatureFlagState>, BoxError> {
        let Some(definition) = self.catalog.find(key) else {
            return Ok(None);
        };
        Ok(Some(self.state(definition, &self.overrides().await?)))
    }

    /// Drops the cached overrides: call it after an override is written.
    pub async fn invalidate(&self) -> Result<(), BoxError> {
        Ok(self.cache.delete(CACHE_KEY).await?)
    }
}

/// What the guards need to read a flag. An undeclared flag, or a failure to read it, reads as off.
#[async_trait]
pub trait FeatureClient: Send + Sync {
    async fn is_enabled(&self, key: &str) -> bool;
}

#[async_trait]
impl FeatureClient for FeatureFlags {
    async fn is_enabled(&self, key: &str) -> bool {
        matches!(self.get(key).await, Ok(Some(state)) if state.enabled)
    }
}

/// Goes on, or fails with a 404 `Tars.FeatureDisabled` when one of the flags is off.
pub async fn require_features(client: &dyn FeatureClient, keys: &[&str]) -> Result<(), TarsError> {
    for key in keys {
        if !client.is_enabled(key).await {
            return Err(TarsError::not_found(
                codes::FEATURE_DISABLED,
                format!("Feature '{key}' is disabled."),
            ));
        }
    }
    Ok(())
}

/// Lets a request through only while every flag is on: `.route_layer(FeatureLayer::new(client, ["finances.import"]))`.
#[derive(Clone)]
pub struct FeatureLayer {
    client: Arc<dyn FeatureClient>,
    keys: Arc<[String]>,
}

impl FeatureLayer {
    pub fn new(
        client: Arc<dyn FeatureClient>,
        keys: impl IntoIterator<Item = impl Into<String>>,
    ) -> Self {
        Self {
            client,
            keys: keys.into_iter().map(Into::into).collect(),
        }
    }
}

impl<S> Layer<S> for FeatureLayer {
    type Service = FeatureService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        FeatureService {
            inner,
            layer: self.clone(),
        }
    }
}

#[derive(Clone)]
pub struct FeatureService<S> {
    inner: S,
    layer: FeatureLayer,
}

impl<S> Service<Request<Body>> for FeatureService<S>
where
    S: Service<Request<Body>, Response = Response, Error = Infallible> + Clone + Send + 'static,
    S::Future: Send + 'static,
{
    type Response = Response;
    type Error = Infallible;
    type Future = BoxFuture<'static, Result<Response, Infallible>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: Request<Body>) -> Self::Future {
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let layer = self.layer.clone();
        Box::pin(async move {
            let keys: Vec<&str> = layer.keys.iter().map(String::as_str).collect();
            match require_features(layer.client.as_ref(), &keys).await {
                Ok(()) => inner.call(request).await,
                Err(error) => Ok(HttpError::from(error).into_response()),
            }
        })
    }
}
