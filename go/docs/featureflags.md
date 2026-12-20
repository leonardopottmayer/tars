# Feature flags

```go
catalog, err := featureflags.NewCatalog([]featureflags.Definition{
    {Key: "finances"}, {Key: "finances.import", Parent: "finances"}, {Key: "beta", Off: true},
})
flags := &featureflags.Flags{Catalog: catalog, Store: store, Cache: redisCache}
openfeature.SetProviderAndWait(flags)
client := openfeature.NewClient("orders")

mux.Handle("POST /imports", featureflags.Middleware(client, web.Options{}.WriteError, "finances.import")(h))
authorization.Options{Features: featureflags.Enabled(client)}
```

Flags are global and boolean: on by default (`Off` turns that around), off whenever a parent is off. The store holds
the overrides an administrator wrote; they are cached under `feature-flags:overrides` (5 minutes), so call
`Invalidate` after a write. The provider answers `STATIC` for an override, `DEFAULT` for the declared default,
`DISABLED` when an ancestor is off, `FLAG_NOT_FOUND` for an undeclared key. A disabled feature answers 404
`Tars.FeatureDisabled`.
