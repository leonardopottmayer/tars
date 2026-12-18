# Security / Passkeys — Overview

Passkeys (WebAuthn Level 3, FIDO2): sign-in with a key pair kept by the user's device or password manager
(iCloud Keychain, Google Password Manager, Windows Hello, Bitwarden). The application keeps only the public
key. The wire rules are in [spec/passkeys.md](../../../../spec/passkeys.md).

---

## Packages

| Package | Level | Role |
|---|---|---|
| `Pottmayer.Tars.Security.Passkeys.Abstractions` | Abstractions | `IPasskeyService`, `IPasskeyEngine`, the stores, the records, `PasskeyErrors` |
| `Pottmayer.Tars.Security.Passkeys` | Runtime | `PasskeyService`, `InMemoryPasskeyCeremonyStore`, `PasskeysOptions` (`.Options`) and its validation, DI |
| `Pottmayer.Tars.Security.Passkeys.Fido2` | Adapter | `Fido2PasskeyEngine` over [Fido2NetLib](https://github.com/passwordless-lib/fido2-net-lib) |

The engine does only the WebAuthn checks (origin, RP ID, challenge, type, user verification, signature).
The service keeps everything else: single-use, expiring ceremonies, one credential id across all users, the
user handle owning the credential, and the signature counter. Another library, or an engine of our own, only
implements `IPasskeyEngine`'s four methods.

## The two ceremonies

```
Registration (signed in)                          Sign-in (anonymous)
 BeginRegistrationAsync(user)                     BeginSignInAsync()
   → ceremonyId + creation options JSON             → ceremonyId + request options JSON
 browser: navigator.credentials.create(...)       browser: navigator.credentials.get(...)
 FinishRegistrationAsync(ceremonyId, response,    FinishSignInAsync(ceremonyId, response)
   name) → StoredPasskey                            → PasskeySignIn (user handle, credential id)
```

Options and responses are the WebAuthn Level 3 JSON forms: the browser reads the options with
`PublicKeyCredential.parseCreationOptionsFromJSON` / `parseRequestOptionsFromJSON` and sends
`credential.toJSON()` back as is.

Credentials are discoverable (`residentKey: required`), user verification is required and there is no
attestation. A sign-in names no user: the passkey says who it is, through the user handle the application
chose at registration (opaque bytes, never an e-mail or a name).

`PasskeySignIn` is not a token: the application checks the account (active, approved…) and issues its tokens
itself, for example through `ITokenIssuer`. A passkey is two factors (the device and the biometric or PIN), so
it usually skips the TOTP step.

## Configuration

```json
{
  "Tars": {
    "Security": {
      "Passkeys": {
        "RpId": "example.com",
        "RpName": "Example",
        "Origins": [ "https://example.com" ],
        "CeremonyLifetime": "00:05:00",
        "Timeout": "00:01:00"
      }
    }
  }
}
```

| Option | Default | |
|---|---|---|
| `RpId` | required | the domain the passkeys belong to; a passkey works only there (`localhost` in development) |
| `RpName` | required | the name the device shows |
| `Origins` | required | full origins accepted in responses, with scheme and port |
| `CeremonyLifetime` | 5 minutes | how long a begun ceremony waits |
| `Timeout` | 60 seconds | sent to the browser |

The options are validated at startup.

## Registration

```csharp
builder.Services.AddSingleton(TimeProvider.System);    // the service and the ceremony store need a clock
builder.AddTarsPasskeysOptions();
builder.Services.AddTarsPasskeys();
builder.Services.AddTarsPasskeysInMemoryCeremonyStore();   // one instance; several need a shared store
builder.Services.AddTarsPasskeysFido2();
builder.Services.AddScoped<IPasskeyCredentialStore, MyPasskeyStore>(); // the application's table
```

`IPasskeyCredentialStore` is the application's: find by credential id, list a user's passkeys, add, and record
a use (new counter, synced or not, when). Listing, renaming and removing passkeys on a settings screen go
straight to the application's own table.

## Errors

| Code | Type | When |
|---|---|---|
| `Tars.Passkey.CeremonyNotFound` | Validation | unknown, used or expired ceremony, or one of the other kind |
| `Tars.Passkey.VerificationFailed` | Unauthorized | the engine refused the response, the user handle does not own the credential, or the counter did not go up |
| `Tars.Passkey.UnknownCredential` | Unauthorized | the passkey is not stored |
| `Tars.Passkey.CredentialExists` | Conflict | the credential id is already registered |

At sign-in, an application answers the last three the same way, so a response does not say which accounts exist.

## Tests

`spec/conformance/passkeys.json` holds ceremonies recorded with a software authenticator
(`spec/conformance/generators/passkeys.mjs`): good ones the service must accept and tampered ones it must refuse,
each for one rule. The .NET tests run them through `PasskeyService` and `Fido2PasskeyEngine`.
