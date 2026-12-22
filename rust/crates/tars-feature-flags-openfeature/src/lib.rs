//! OpenFeature over the Tars flags. [`TarsProvider`] answers OpenFeature from [`FeatureFlags`]: boolean and global
//! (the evaluation context is ignored), reason `STATIC` for a stored override, `DEFAULT` for the declared default,
//! `DISABLED` when an ancestor is off, variant `on` or `off`. An undeclared key is `FLAG_NOT_FOUND`, any other type
//! `TYPE_MISMATCH`. [`OpenFeatureClient`] lets the Tars guards read flags through an OpenFeature client, so another
//! provider can stand in.

use async_trait::async_trait;
use open_feature::provider::{FeatureProvider, ProviderMetadata, ResolutionDetails};
use open_feature::{
    Client, EvaluationContext, EvaluationError, EvaluationErrorCode, EvaluationReason,
    EvaluationResult, StructValue,
};
use tars_feature_flags::{FeatureClient, FeatureFlags, Reason};

/// `OpenFeature::singleton_mut().await.set_provider(TarsProvider::new(flags)).await`.
pub struct TarsProvider {
    flags: FeatureFlags,
    metadata: ProviderMetadata,
}

impl TarsProvider {
    pub fn new(flags: FeatureFlags) -> Self {
        Self {
            flags,
            metadata: ProviderMetadata::new("Tars"),
        }
    }
}

fn error<T>(code: EvaluationErrorCode, message: String) -> EvaluationResult<T> {
    Err(EvaluationError {
        code,
        message: Some(message),
    })
}

fn mismatch<T>() -> EvaluationResult<T> {
    error(
        EvaluationErrorCode::TypeMismatch,
        "Tars feature flags are boolean.".into(),
    )
}

#[async_trait]
impl FeatureProvider for TarsProvider {
    fn metadata(&self) -> &ProviderMetadata {
        &self.metadata
    }

    async fn resolve_bool_value(
        &self,
        flag_key: &str,
        _: &EvaluationContext,
    ) -> EvaluationResult<ResolutionDetails<bool>> {
        let state = match self.flags.get(flag_key).await {
            Ok(Some(state)) => state,
            Ok(None) => {
                return error(
                    EvaluationErrorCode::FlagNotFound,
                    format!("Feature flag '{flag_key}' is not declared."),
                );
            }
            Err(e) => return error(EvaluationErrorCode::General(e.to_string()), e.to_string()),
        };
        let mut details = ResolutionDetails::new(state.enabled);
        details.variant = Some(if state.enabled { "on" } else { "off" }.into());
        details.reason = Some(match state.reason() {
            Reason::Static => EvaluationReason::Static,
            Reason::Default => EvaluationReason::Default,
            Reason::Disabled => EvaluationReason::Disabled,
        });
        Ok(details)
    }

    async fn resolve_int_value(
        &self,
        _: &str,
        _: &EvaluationContext,
    ) -> EvaluationResult<ResolutionDetails<i64>> {
        mismatch()
    }

    async fn resolve_float_value(
        &self,
        _: &str,
        _: &EvaluationContext,
    ) -> EvaluationResult<ResolutionDetails<f64>> {
        mismatch()
    }

    async fn resolve_string_value(
        &self,
        _: &str,
        _: &EvaluationContext,
    ) -> EvaluationResult<ResolutionDetails<String>> {
        mismatch()
    }

    async fn resolve_struct_value(
        &self,
        _: &str,
        _: &EvaluationContext,
    ) -> EvaluationResult<ResolutionDetails<StructValue>> {
        mismatch()
    }
}

/// An OpenFeature client as the guards' [`FeatureClient`]: `FeatureLayer::new(Arc::new(OpenFeatureClient(client)), ...)`.
pub struct OpenFeatureClient(pub Client);

#[async_trait]
impl FeatureClient for OpenFeatureClient {
    async fn is_enabled(&self, key: &str) -> bool {
        self.0
            .get_bool_value(key, None, None)
            .await
            .unwrap_or(false)
    }
}
