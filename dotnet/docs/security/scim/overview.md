# Security / SCIM — Overview

SCIM 2.0 (RFC 7643 and RFC 7644): a company directory (Microsoft Entra ID, Okta, Google Workspace) creates, updates
and deactivates the application's users and groups on its own. The application is the service provider; the
directory is the client. The wire rules are in [spec/scim.md](../../../../spec/scim.md).

---

## Packages

| Package | Level | Role |
|---|---|---|
| `Pottmayer.Tars.Security.Scim.Abstractions` | Abstractions | `ScimUser`, `ScimGroup`, the filter tree (`ScimFilter`), `IScimUserStore`, `IScimGroupStore`, `ScimException` |
| `Pottmayer.Tars.Security.Scim` | Runtime | `ScimService`, `ScimFilterParser`, `ScimFilters`, `ScimPatch`, `ScimJson`, `ScimDiscovery`, in-memory stores |
| `Pottmayer.Tars.Security.Scim.AspNetCore` | ASP.NET Core | the endpoints under `/scim/v2` and the `scim` scope policy |

There is no SCIM library underneath: the filter grammar and PATCH are written here against the spec's vectors,
including what Entra and Okta send (`"op": "Replace"`, `"active": "False"`, members removed by a value list,
extension attributes as `urn:…:enterprise:2.0:User:department` keys).

## Registration

```csharp
builder.Services.AddSingleton(TimeProvider.System);    // the service stamps meta.created and meta.lastModified

builder.Services.AddScoped<IScimUserStore, MyScimUsers>();     // the application's users
builder.Services.AddScoped<IScimGroupStore, MyScimGroups>();   // the application's groups
// or, for development and tests:
// builder.Services.AddTarsScimInMemoryUserStore();
// builder.Services.AddTarsScimInMemoryGroupStore();

builder.Services.AddTarsScimService();                // needs both stores and the clock

builder.Services.AddAuthentication(/* the scheme that reads the directory's token */);
builder.Services.AddAuthorization();
builder.Services.AddTarsScimAuthorizationPolicy();    // authenticated, with scim in scope
```

```csharp
app.UseAuthentication();
app.UseAuthorization();
app.MapTarsScimEndpoints();                            // /scim/v2/Users, /Groups, /ServiceProviderConfig, /ResourceTypes, /Schemas
```

The directory's token is an access token from the [identity provider](../identity-provider/overview.md) with the
`scim` scope (client credentials, the directory as a confidential client), or a long-lived token the application
issues for the directory with that scope.

## The stores

The stores are the application's, over its own user and group tables:

- `ListAsync` gets the filter already parsed and checked against the known attributes. A store that filters in
  memory calls `ScimFilters.Matches(filter, user)`; a database store translates at least what directories send
  (`userName eq`, `externalId eq`, `displayName eq`) and may fall back to `Matches` for the rest.
- `ReplaceAsync` with `Active = false` is a deactivation: the application blocks sign-in and ends the user's sessions
  and refresh tokens (`IArtifactStore.RevokeGrantAsync` for the provider's grants).
- `DeleteAsync` deletes or only deactivates: the application decides.
- `userName` and group `displayName` are unique case-insensitively. `CreateAsync` and `ReplaceAsync` keep them so with
  a unique index (on the lower-cased value) and throw `ScimException(409, ScimErrorTypes.Uniqueness, ...)` when one is
  taken. The service checks first only for a clear error: two racing writes both pass that check. The in-memory stores
  do this under a lock.

## Errors

SCIM error bodies (RFC 7644, section 3.12), not Problem Details: `404` without `scimType`, `409` `uniqueness`, `400`
with `invalidFilter`, `invalidPath`, `invalidSyntax`, `invalidValue`, `mutability` or `noTarget`.

## Tests

`ScimConformanceTests` runs `spec/conformance/scim.json` (filters, filters that don't parse, PATCH);
`ScimEndpointsTests` provisions a user and a group over HTTP the way Entra and Okta do.
