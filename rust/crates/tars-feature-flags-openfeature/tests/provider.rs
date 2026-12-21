use open_feature::{EvaluationErrorCode, EvaluationReason, OpenFeature};
use std::sync::Arc;
use tars_feature_flags::*;
use tars_feature_flags_openfeature::{OpenFeatureClient, TarsProvider};

#[tokio::test]
async fn answers_through_openfeature() {
    let catalog = FeatureFlagCatalog::new([vec![
        FeatureFlagDefinition::new("finances"),
        FeatureFlagDefinition::new("finances.import").child_of("finances"),
    ]])
    .unwrap();
    let store = Arc::new(MemoryFeatureFlagStore::default());
    store.set("finances", Some(false));
    let mut api = OpenFeature::singleton_mut().await;
    api.set_provider(TarsProvider::new(FeatureFlags::new(catalog, store)))
        .await;
    let client = api.create_client();
    drop(api);

    let details = client
        .get_bool_details("finances.import", None, None)
        .await
        .unwrap();
    assert!(!details.value);
    assert_eq!(details.reason, Some(EvaluationReason::Disabled));
    assert_eq!(details.variant.as_deref(), Some("off"));
    let details = client
        .get_bool_details("finances", None, None)
        .await
        .unwrap();
    assert_eq!(details.reason, Some(EvaluationReason::Static));
    let missing = client
        .get_bool_details("nope", None, None)
        .await
        .unwrap_err();
    assert_eq!(missing.code, EvaluationErrorCode::FlagNotFound);
    let wrong = client
        .get_string_value("finances", None, None)
        .await
        .unwrap_err();
    assert_eq!(wrong.code, EvaluationErrorCode::TypeMismatch);

    assert!(!OpenFeatureClient(client).is_enabled("finances").await);
}
