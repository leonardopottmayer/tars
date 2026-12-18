# Webhooks (v1, draft)

How an application sends events to URLs that other systems registered, and how it checks the webhooks it receives,
so a webhook signed by one implementation verifies in the other, and in any library that follows the same standards.
The default is [Standard Webhooks](https://www.standardwebhooks.com) 1.0. [HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421)
(RFC 9421) is the other scheme, for receivers that ask for it and for verifying any RFC 9421 signature that comes in.
Values inside a payload follow the [JSON](json.md) contract.

## The request

A webhook is one `POST` to the endpoint's URL, with a JSON body and `content-type: application/json`.

```json
{ "type": "orders.order-paid", "version": 1, "timestamp": "2026-12-17T13:05:00Z", "data": { "orderId": "42" } }
```

| Field | Value |
|---|---|
| `type` | the event name, as [events](events.md) names it |
| `version` | the event version |
| `timestamp` | when the fact happened (the event's occurred-at), RFC 3339 in UTC |
| `data` | the event payload |

Standard Webhooks recommends `type`, `timestamp` and `data`; `version` is Tars' addition, since a receiver reads every
version of an event on one URL.

| Header | Value |
|---|---|
| `webhook-id` | the message id: the event id (a UUID). The same on every attempt and every retry of that event to that endpoint |
| `webhook-timestamp` | when **this attempt** was signed, in unix seconds |
| `webhook-signature` | the Standard Webhooks signatures (that scheme only) |
| `content-digest`, `signature-input`, `signature` | the RFC 9421 signature (that scheme only) |

The signature covers the exact bytes sent: a sender serializes the body once and signs and sends those bytes, and a
receiver verifies the raw body before parsing it.

## Standard Webhooks (the default scheme)

Two versions, told apart by the prefix of each signature in `webhook-signature`.

| Version | Algorithm | Signed content | Keys |
|---|---|---|---|
| `v1` | HMAC-SHA256 | `{webhook-id}.{webhook-timestamp}.{body}` | a secret `whsec_{base64}` |
| `v2a` | Ed25519 over the SHA-256 digest (32 raw bytes) of the signed content | `{endpointId}.{webhook-id}.{webhook-timestamp}.{body}` | a private key `whsk_{base64}`, a public key `whpk_{base64}` |

- A **`v1` secret** is 32 random bytes when Tars generates it; an imported one is accepted from 24 to 64 bytes. The key is
  the base64-decoded part after `whsec_`.
- A **`v2a` key pair**: `whsk_` holds the 32-byte Ed25519 seed, `whpk_` the 32-byte public key, both base64.
  `endpointId` is the endpoint's id as the sender knows it: never sent, never taken from the request, and it can't
  contain `.`. It binds the signature to one endpoint, so a webhook replayed to another endpoint of the same receiver
  fails.
- The header value is `{version},{base64(signature)}`: `v1,K5oZfzN9...`, `v2a,kG9XaxZj...`. Base64 is the standard
  alphabet with padding.
- **Rotation**: the header holds several signatures separated by a space, one per active key. A verifier accepts the
  webhook when any one of them verifies against a key it trusts, ignores versions it doesn't know, and compares `v1`
  signatures in constant time.

## HTTP Message Signatures (RFC 9421)

### Sending: the webhook profile

1. `content-digest` (RFC 9530) of the body: `sha-256=:{base64(SHA-256(body))}:`.
2. Covered components, in this order: `("@method" "@authority" "@path" "@query" "content-type" "content-digest" "webhook-id")`.
   `@authority`, `@path` and `@query` instead of `@target-uri`: a TLS-terminating proxy changes the scheme the receiver
   sees, not the host or path.
3. Parameters, in this order: `created` (the `webhook-timestamp`), `keyid`, `alg`, `tag="tars-webhook"`.
4. Label `webhook`: `signature-input: webhook=(...);created=...;keyid="...";alg="...";tag="tars-webhook"` and
   `signature: webhook=:{base64}:`.

The default algorithm is `ed25519`.

### The signature base

As RFC 9421, section 2.5: one line per covered component, `"{name}": {value}` followed by LF, then
`"@signature-params": {the signature-input value without the label}` with no LF after it. Field names are lowercase;
several instances of a field are joined with `, `. Derived components:

| Component | Value |
|---|---|
| `@method` | the method, as sent: `POST` |
| `@target-uri` | the full URI: `https://example.com/foo?a=1` |
| `@authority` | host, lowercase, `:port` only when not the scheme's default |
| `@scheme` | `http` or `https` |
| `@request-target` | path and query, as sent |
| `@path` | the path; an empty one is `/` |
| `@query` | `?` followed by the query as sent, not decoded; no query is `?` |
| `@query-param;name="x"` | the value of the parameter `x`, read as `application/x-www-form-urlencoded` (a `+` is a space) and percent-encoded again with that format's set: every byte but `A-Z a-z 0-9 * - . _` (a space is `%20`, `~` is `%7E`); `name` is encoded the same way. A parameter that is missing or appears twice fails |
| `@status` | the three-digit status code (responses only) |

Not in v1: the `sf`, `key`, `bs`, `req` and `tr` parameters of a component. A signature that uses them fails
verification instead of being checked partly.

### Algorithms

| `alg` | Algorithm | Signature bytes |
|---|---|---|
| `ed25519` | Ed25519 (RFC 8032), no prehash | 64 |
| `ecdsa-p256-sha256` | ECDSA P-256 with SHA-256 | 64: `r ‖ s`, each 32 bytes big-endian (not DER) |
| `hmac-sha256` | HMAC-SHA256; the key is the secret's bytes | 32 |
| `rsa-pss-sha512` | RSASSA-PSS, SHA-512, MGF1 SHA-512, 64-byte salt | the key's size |

Every implementation signs and verifies these four. An application registers others (the rest of the IANA registry, a
post-quantum one) through the same seam.

### Verifying

1. Pick the label: `webhook` for the profile, or the one the application names; it must be in both `signature-input`
   and `signature`.
2. Resolve the key by `keyid` from the keys the application trusts; an unknown key fails. The algorithm is the key's;
   an `alg` parameter, when present, must be the same.
3. The covered components must include every component the application requires (for the profile: all seven above).
4. `created` is required and must be within the tolerance of now, both ways. When `expires` is present, now must be
   before it.
5. When `content-digest` is covered, it must match the body; `sha-256` and `sha-512` are accepted.
6. Rebuild the signature base and verify the signature.

A failure at any step fails the whole verification.

## Receiving

- **Tolerance**: `webhook-timestamp` (or `created`) more than 5 minutes away from now, before or after, fails with
  `Tars.Webhooks.TimestampOutOfRange`, even with a valid signature. Old webhooks can't be replayed.
- **Duplicates**: delivery is at-least-once. The receiver records each `webhook-id` it processed, per sender, for at
  least the tolerance; a repeated id is answered `2xx` without being processed again.
- **Answer**: `2xx` once the webhook is accepted (`204` with no body by default). A failed verification answers `401`
  with a Problem Details body (see [HTTP responses](http-responses.md)).

## Delivery

Sending goes through the outbox: the message to each endpoint is recorded with the change that caused it, so a
webhook is never lost and never sent for a change that rolled back.

| The receiver answers | Outcome |
|---|---|
| `2xx` | delivered |
| `410 Gone` | failed, and the endpoint is disabled: nothing more is sent to it |
| `429`, `503` with `Retry-After` | retried no earlier than `Retry-After` says, and no earlier than the schedule says |
| anything else: `3xx` (not followed), `4xx`, `5xx`, no answer within 15 seconds, a connection error | retried on the schedule |

The schedule is Standard Webhooks' (the delay after each failed attempt):

| Attempt | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| Delay before it | now | 5 s | 5 min | 30 min | 2 h | 5 h | 10 h | 14 h | 20 h | 24 h |

- Each delay may be increased by up to 10% of random jitter, so endpoints that failed together don't retry together.
- After the tenth attempt fails, the message is failed. An application can send it again by hand: same `webhook-id`,
  new attempts.
- An endpoint with no delivered message for 5 days while its messages kept failing is disabled.
- Each attempt is signed again, with its own `webhook-timestamp`.
- Order is not guaranteed: a receiver orders by the payload's `timestamp` when order matters.

## Secrets at rest

A `v1` secret, a `v2a` private key and an RFC 9421 private key or HMAC secret are stored as
[protected data](protected-data.md) with the context `tars.webhooks.{endpointId}`.

## Customizing

Per principle 2, the scheme is chosen per endpoint, and the application can replace the payload shape, the schedule,
the timeout, the tolerance, the covered components and parameters of the profile, the label, the algorithms (add or
remove) and the duplicate store.

## Errors

| Code | Type | When |
|---|---|---|
| `Tars.Webhooks.InvalidSignature` | unauthorized | a signature header is missing or malformed, no signature verifies, the key is unknown, the algorithm is not allowed, a required component is not covered, or the content digest doesn't match |
| `Tars.Webhooks.TimestampOutOfRange` | unauthorized | the timestamp is outside the tolerance, or the signature expired |

Vectors: [`conformance/webhooks.json`](conformance/webhooks.json): Standard Webhooks `v1` and `v2a` signatures and
verification, RFC 9421 Appendix B examples, the webhook profile, content digests, and delivery outcomes and schedule.
