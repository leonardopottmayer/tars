# Feature flags

Global switches that turn a module or a capability off for everyone. Per-user rules belong to authorization.

```rust
use tars_feature_flags::*;

let catalog = FeatureFlagCatalog::new([
    vec![
        FeatureFlagDefinition::new("finances"),
        FeatureFlagDefinition::new("finances.import").child_of("finances"),
        FeatureFlagDefinition::new("finances.beta").default_off(),
    ],
])?;                                                  // blank or duplicate keys, unknown parents, cycles: Err at startup
let flags = FeatureFlags::new(catalog, Arc::new(my_store));   // your FeatureFlagStore; MemoryFeatureFlagStore for tests

let app = Router::new()
    .route("/imports", post(import))
    .route_layer(FeatureLayer::new(Arc::new(flags.clone()), ["finances.import"]));
```

- A flag is on when its override (or its default) is on and every ancestor is on. An undeclared flag reads as off.
- `FeatureLayer` and `require_features(&client, &["key"])` answer 404 `Tars.FeatureDisabled` when a flag is off.
- `flags.all()` lists every flag with its override and resulting state, for an admin screen. After writing an override
  in your store, call `flags.invalidate()`. Overrides are cached 5 minutes in process; `with_cache(redis_cache, ttl)`
  shares them, so `invalidate` reaches every instance.

## OpenFeature

`tars-feature-flags-openfeature` is the adapter:

```rust
OpenFeature::singleton_mut().await.set_provider(TarsProvider::new(flags)).await;
let client = OpenFeature::singleton().await.create_client();
let layer = FeatureLayer::new(Arc::new(OpenFeatureClient(client)), ["finances.import"]);
```

The provider is boolean and global: reason `STATIC` for an override, `DEFAULT` for the declared default, `DISABLED`
when an ancestor is off, variant `on`/`off`; an undeclared key is `FLAG_NOT_FOUND`, another type `TYPE_MISMATCH`. The
same rules as the Node package.

## Composition

| Build | Needs |
|---|---|
| `FeatureFlagCatalog::new(modules)` | each module's definitions |
| `FeatureFlags::new(catalog, store)` | a `FeatureFlagStore`; optional `with_cache(Cache, ttl)` |
| `FeatureLayer::new(client, keys)` | any `FeatureClient`: `FeatureFlags` or `OpenFeatureClient` |
| `TarsProvider::new(flags)` | `FeatureFlags` |
