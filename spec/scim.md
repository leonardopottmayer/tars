# SCIM (v1)

A company directory (Microsoft Entra ID, Okta, Google Workspace) creates, updates and deactivates the users and groups of a Tars application on its own, with SCIM 2.0: RFC 7643 (the schemas) and RFC 7644 (the protocol). The Tars application is the **service provider**; the directory is the client. This contract fixes what the service provider accepts and answers, so a directory configured against one implementation provisions the other.

## Endpoints

Under a base URL, `/scim/v2` by default:

| Path | Methods |
|---|---|
| `/Users` | `GET` (list and filter), `POST` |
| `/Users/{id}` | `GET`, `PUT`, `PATCH`, `DELETE` |
| `/Groups` | `GET`, `POST` |
| `/Groups/{id}` | `GET`, `PUT`, `PATCH`, `DELETE` |
| `/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` | `GET` |

Not offered: `/Bulk`, `/Me`, `POST /.search`, sorting, ETags, password changes. `/ServiceProviderConfig` says so: `patch.supported` `true`, `filter.supported` `true` with `maxResults` 1000, and `bulk`, `changePassword`, `sort`, `etag` `false`; `authenticationSchemes` holds `oauthbearertoken`.

Requests and answers are `application/scim+json`; `application/json` is accepted too.

## Authentication

`Authorization: Bearer <token>`: an access token from the [identity provider](identity-provider.md) with the `scim` scope (client credentials, the directory being the client), or a long-lived token the application issues for the directory. Without it, `401`.

## Resources

### User (`urn:ietf:params:scim:schemas:core:2.0:User`)

| Attribute | Notes |
|---|---|
| `id` | set by the service provider, a string; never changes |
| `externalId` | the directory's id, stored as sent |
| `userName` | required, unique **case-insensitively** |
| `name` | `givenName`, `familyName`, `formatted` |
| `displayName` | |
| `emails` | `[{"value", "type", "primary"}]`; at most one `primary` |
| `active` | `false` deactivates: the user can't sign in and their sessions and refresh tokens end |
| `groups` | read-only, from the groups' `members` |
| `meta` | `resourceType`, `created`, `lastModified` (RFC 3339), `location` |

The enterprise extension (`urn:ietf:params:scim:schemas:extension:enterprise:2.0:User`) is accepted for `employeeNumber`, `department` and `manager.value`. An attribute outside these is ignored on write and never returned, since directories send many the application doesn't keep.

### Group (`urn:ietf:params:scim:schemas:core:2.0:Group`)

`id`, `externalId`, `displayName` (required, unique case-insensitively), `members` (`[{"value": "<user id>", "display"}]`; only users are members in v1) and `meta`.

## Listing and filtering

`GET /Users?filter=…&startIndex=1&count=100`. `startIndex` is 1-based (default 1); `count` defaults to 100 and is capped at 1000. The answer is a `ListResponse`:

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
  "totalResults": 1,
  "startIndex": 1,
  "itemsPerPage": 1,
  "Resources": [{ "...": "..." }]
}
```

The filter grammar is RFC 7644, section 3.4.2.2, all of it:

- comparisons `eq`, `ne`, `co`, `sw`, `ew`, `gt`, `ge`, `lt`, `le` and presence `pr`;
- `and`, `or`, `not ( … )` and parentheses; `not` binds tighter than `and`, and `and` tighter than `or`;
- attribute paths with sub-attributes (`name.familyName`), schema-qualified paths (`urn:ietf:params:scim:schemas:core:2.0:User:userName`) and value filters (`emails[type eq "work" and value co "@example.com"]`);
- values: JSON strings, numbers, `true`, `false`, `null`.

Operators and attribute names are case-insensitive. String comparisons are case-insensitive except for `id`, `externalId` and `meta.*`. A filter that doesn't parse, or uses an unknown attribute, is `400` with `scimType` `invalidFilter`.

The filter is parsed into a tree the vectors fix, each node one of:

```
{"op": "eq"|"ne"|"co"|"sw"|"ew"|"gt"|"ge"|"lt"|"le", "path": "<attribute path>", "value": <value>}
{"op": "pr", "path": "<attribute path>"}
{"op": "and"|"or", "left": <node>, "right": <node>}
{"op": "not", "filter": <node>}
{"op": "valuePath", "path": "<attribute>", "filter": <node>}
```

`op` is lowercase; `path` keeps the spelling it was written with (a schema prefix included). `and` and `or` are left-associative.

## Changing resources

- `POST` creates and answers `201` with the resource and `Location`. A duplicate `userName` (or group `displayName`) is `409` with `scimType` `uniqueness`.
- `PUT` replaces every writable attribute; one left out is cleared. `id` and `meta` are ignored.
- `PATCH` takes `{"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], "Operations": [...]}`, applied in order, all or nothing. Each operation has `op` (`add`, `replace`, `remove`, case-insensitive, since Entra sends `Add`), an optional `path` and a `value`:
  - **without `path`**, `value` is an object whose attributes are added or replaced, as in RFC 7644, section 3.5.2.1;
  - `add` to a multi-valued attribute appends the values whose `value` is not there yet; `replace` swaps the whole attribute, or with a value filter (`emails[type eq "work"].value`) only the matching values;
  - `remove` needs a `path`; with a value filter it removes the matching values (`members[value eq "2819c223"]`), and on a multi-valued attribute with a `value` list it removes the values with those `value`s (how Entra and Okta remove group members). A multi-valued attribute left empty is removed. Removing a required attribute is `400` `mutability`; a `path` that doesn't parse is `400` `invalidPath`; `remove` with no `path` is `400` `noTarget`.
  The answer is `200` with the resource.
- `DELETE` answers `204`. The application decides whether that deletes or only deactivates the user.

## Errors

The SCIM error body (RFC 7644, section 3.12), not Problem Details: directories parse this one. This is a deviation from [D6](README.md#decisions), limited to the SCIM endpoints.

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:Error"],
  "status": "409",
  "scimType": "uniqueness",
  "detail": "userName is already taken."
}
```

`status` is a string. Unknown resource: `404` with no `scimType`.

Vectors: [`conformance/scim.json`](conformance/scim.json): filters and the tree they parse into, filters that don't parse, and PATCH requests with the resource they produce or the error they cause.
