# Authorization

```go
b := &authorization.Builder{}
b.Module("finances", "").Resource("cards", "").CRUD().Actions("close")
b.Module("beta", "beta-flag").Resource("reports", "").Actions("run") // behind a feature flag
catalog, err := b.Build()

authz, err := authorization.New(authorization.Options{Catalog: catalog, Store: myGrantsStore, Cache: cache, Features: flags.IsOn})
mux.Handle("DELETE /cards/{id}", authz.Require(webOptions.WriteError, "finances.cards.delete")(deleteCard))
err := authz.Authorize(ctx, "finances.cards.close") // 403 Tars.PermissionDenied, or 404 Tars.FeatureDisabled
```

Keys are `module.resource.action`; grants are patterns (`finances.cards.delete`, `finances.cards.*`, `finances.*`, `*`);
a subject's permissions are its roles' patterns ∪ its allows − its denies, a deny winning over any allow
(spec/permissions.md). They are read from the application's `GrantsStore` by the subject id (`sub`), never from the
token, and cached (5 min) in `caching`; `Invalidate(subject)` and `InvalidateAll()` drop them.

A request made with an API key (claims `api_key_id`, `api_key_access`, `api_key_permission`) does only what the key's
owner holds **and** the key lists, unless its access is `full`.
