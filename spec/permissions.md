# Permissions (v1, draft)

How a permission is named and how grants combine, so a role defined once means the same thing in every service, and one admin panel can manage the permissions of services written in different languages.

## Permission key

A permission is one action: `module.resource.action`, like `finances.cards.delete` or `finances.imports.run`.

- Exactly three segments separated by `.`: module, resource, action.
- No segment is blank or contains `*`.

Vectors: [`conformance/permission-keys.json`](conformance/permission-keys.json).

## Grant patterns

A grant is a pattern that covers keys:

| Pattern | Covers |
|---|---|
| `finances.cards.delete` | exactly that key |
| `finances.cards.*` | every key that starts with `finances.cards.` |
| `finances.*` | every key that starts with `finances.`, at any depth |
| `*` | every key |

Matching is case-sensitive. `*` is only meaningful alone or as the whole last segment: `finances.ca*` is an exact key that matches nothing.

## How grants combine

A subject's effective permissions are:

> the patterns of all its roles ∪ its direct allows − its direct denies

Allows and denies are both patterns. A key is granted when some allow covers it and no deny covers it: a deny wins over any allow, including `*`. Each service computes this from the subject id (`sub` claim) and the grants store; grants never travel in the token.

Vectors: [`conformance/permission-grants.json`](conformance/permission-grants.json).

## Not yet in the spec

The **permission catalog** (each service publishing the permissions it declares, so one admin panel can list them all) gets a format here when the first panel needs it.
