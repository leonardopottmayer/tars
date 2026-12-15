# Passkeys (v1, draft)

Sign-in with passkeys (WebAuthn Level 3, FIDO2). The browser talks WebAuthn to the device; the server opens
and finishes **ceremonies**. This contract fixes what crosses the wire between a frontend and any Tars
backend, so one frontend works with either implementation, and the rules both implementations enforce.

## The browser exchange

Options and responses are the WebAuthn Level 3 JSON forms: `PublicKeyCredentialCreationOptionsJSON` and
`PublicKeyCredentialRequestOptionsJSON` from the server, `RegistrationResponseJSON` and
`AuthenticationResponseJSON` (the browser's `credential.toJSON()`) back. Binaries are base64url without
padding (RFC 4648, section 5).

A ceremony is two round trips: begin returns a **ceremony id** and the options; finish takes the ceremony id
and the browser's response. How an application carries them (routes, field names) is its own choice.

## What Tars asks for

| Option | Value | Why |
|---|---|---|
| `authenticatorSelection.residentKey` | `required` | discoverable credentials: a sign-in names no user |
| `userVerification` | `required` | the device asked for a biometric or a PIN: the passkey is two factors |
| `attestation` | `none` | the authenticator's brand is not checked; the user's device stays private |
| `allowCredentials` at sign-in | empty | any passkey of the relying party |
| `excludeCredentials` at registration | the user's existing credential ids | one device does not register twice |

## Rules

1. A ceremony is **single-use** and **expires** (default five minutes). Finishing consumes it, whether the check
   passes or not. A registration ceremony can't be finished as a sign-in, nor the reverse.
2. **User verification** must be set in the authenticator data.
3. The client data `origin` must be one of the configured origins, its `type` must match the ceremony
   (`webauthn.create`, `webauthn.get`) and its `challenge` must be the one the ceremony issued. The
   authenticator data's `rpIdHash` must be the SHA-256 of the configured RP ID.
4. The sign-in signature must verify with the stored public key (COSE).
5. A credential id is unique across all users.
6. **Signature counter:** when the stored counter or the received one is above zero, the received one must be
   greater. Synced passkeys always send zero, so zero after zero passes.
7. The **user handle** is opaque bytes chosen by the application, never an e-mail or a name; at sign-in it must
   be the one stored with the credential.

## Errors

Area `Tars.` ([D1](README.md#decisions)), as Problem Details when an application returns them:

| Code | When |
|---|---|
| `Tars.Passkey.CeremonyNotFound` | the ceremony is unknown, used, expired or of the other kind |
| `Tars.Passkey.VerificationFailed` | rules 2–4, 6 or 7 fail, or the response is malformed |
| `Tars.Passkey.UnknownCredential` | the credential is not stored |
| `Tars.Passkey.CredentialExists` | rule 5 at registration |

At sign-in an application should answer the last three alike, so a response does not reveal which accounts exist.

A passkey sign-in sets `amr: ["hwk"]` when the application puts `amr` in its tokens ([tokens](tokens.md)).

Vectors: [`conformance/passkeys.json`](conformance/passkeys.json), recorded with a software authenticator by
[`conformance/generators/passkeys.mjs`](conformance/generators/passkeys.mjs). Each refused case breaks one rule
and is otherwise signed correctly.
