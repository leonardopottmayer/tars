# Webhooks

`tars-webhooks` implements spec/webhooks.md's default scheme, Standard Webhooks 1.0.

```rust
// Sending: one attempt, signed now, with every active key (rotation).
let endpoint = Endpoint { url, keys: vec![SigningKey::v1(&secret)?] };
let attempt = deliver(&tars_webhooks::client(), &endpoint, &event_id, &body, attempt_number).await;
match attempt.outcome {
    Outcome::Delivered => {}
    Outcome::Disable => disable(endpoint),                                // 410 Gone
    Outcome::Retry => schedule(attempt.retry_in),                         // None: out of attempts
}

// Receiving: verify the raw body before parsing it.
let verifier = WebhookVerifier::new(vec![TrustedKey::v1(&secret)?], None);
verifier.verify_headers(&headers, &body)?;                                // 401 Problem Details through HttpError
```

- `v1` (HMAC-SHA256, `whsec_`) and `v2a` (Ed25519 over SHA-256, `whsk_`/`whpk_`, bound to the endpoint id);
  `generate_secret()` and `generate_key_pair()`.
- 5-minute tolerance both ways (`.tolerance(..)`); unknown versions ignored; `v1` compared in constant time.
- `content_digest("sha-256" | "sha-512", body)` (RFC 9530).
- `outcome(status)`, `next_attempt(failed_attempt, retry_after, failed_at)`, `SCHEDULE`: the delivery rules alone.
- RFC 9421 HTTP Message Signatures are not ported (DECISIONS 21).
- Store secrets as protected data with the context `tars.webhooks.{endpointId}` (tars-data-protection).
