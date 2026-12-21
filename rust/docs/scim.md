# SCIM

`tars-scim` is the SCIM 2.0 service provider of [spec/scim.md](../../spec/scim.md): a company directory (Entra ID,
Okta, Google Workspace) creates, updates and deactivates the application's users and groups.

```rust
let scim = Arc::new(ScimService::new(Arc::new(my_user_store), Arc::new(my_group_store)));
let app = Router::new()
    .nest("/scim/v2", scim.router("scim"))      // a token with the scim scope
    .layer(UserContextLayer::new(verifier));    // tars-user-context puts the User on the request
```

- `ScimStore<ScimUser>` and `ScimStore<ScimGroup>` are the application's. `list` gets a parsed, checked `Filter`:
  `matches` evaluates one in memory (`MemoryScimStore` does), a database store translates at least what directories
  send (`userName eq`, `externalId eq`, `members[value eq]`). Keep a unique index on `userName` and `displayName`
  (case-insensitive) and answer `ScimError(409, uniqueness)` from it.
- `parse_filter` covers the whole RFC 7644 grammar; `apply_patch` applies a PatchOp in order, all or nothing, with
  Entra's and Okta's ways of removing members.
- Errors are the SCIM error body (`status` as a string, `scimType`), not Problem Details.
- `active: false` comes to the store as a `replace`: end the user's sessions and refresh tokens there.

## Composition

| Build | Needs |
|---|---|
| `ScimService::new(users, groups)` | a `ScimStore` of users and one of groups |
| `service.router(scope)` | `UserContextLayer` in front, to nest under the base path |
