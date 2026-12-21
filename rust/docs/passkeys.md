# Passkeys

`tars-passkeys` runs the two WebAuthn ceremonies of [spec/passkeys.md](../../spec/passkeys.md), each in two round
trips, and keeps the rules that are not cryptography: single-use ceremonies that expire, one credential id across all
users, the user handle owning the credential, the signature counter. The WebAuthn checks are a `PasskeyEngine`:
`tars-passkeys-rustcrypto` is one on the RustCrypto crates (ES256, EdDSA, RS256; no OpenSSL).

```rust
let options = PasskeysOptions::new("example.com", "Example", vec!["https://example.com".into()]);
let engine = Arc::new(RustCryptoPasskeyEngine::new(options.clone())?);
let passkeys = PasskeyService::new(engine, Arc::new(my_credentials), Arc::new(MemoryPasskeyCeremonyStore::default()), options)?;

// Registration: send options_json to navigator.credentials.create, then finish with credential.toJSON().
let ceremony = passkeys.begin_registration(&PasskeyUser { handle, name, display_name }).await?;
let stored = passkeys.finish_registration(&ceremony.ceremony_id, &response_json, "iPhone").await?;

// Sign-in: any passkey of the relying party; the user handle says who signed in.
let ceremony = passkeys.begin_sign_in().await;
let PasskeySignIn { user_handle, .. } = passkeys.finish_sign_in(&ceremony.ceremony_id, &response_json).await?;
```

- Failures are `TarsError`s with the codes of the spec: `Tars.Passkey.CeremonyNotFound` (validation),
  `VerificationFailed`, `UnknownCredential` (unauthorized), `CredentialExists` (conflict).
- The options ask for a discoverable credential, user verification and no attestation; a sign-in allows any credential.
  The engine does not check an attestation statement, so the authenticator's brand is never trusted.
- `MemoryPasskeyCeremonyStore` is for one instance; several instances need a shared `PasskeyCeremonyStore`.
- Put `amr: ["hwk"]` in the tokens you issue after a passkey sign-in.

## Composition

| Build | Needs |
|---|---|
| `RustCryptoPasskeyEngine::new(options)` | the relying party options |
| `PasskeyService::new(engine, credentials, ceremonies, options)` | a `PasskeyEngine`, your `PasskeyCredentialStore`, a `PasskeyCeremonyStore` |
