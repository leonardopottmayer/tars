# Security / TOTP — Overview

A second factor from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password...): a 6-digit
code that changes every 30 seconds (RFC 6238). The wire and storage rules are in
[spec/totp.md](../../../../spec/totp.md), so a user enrolled by a .NET service signs in through a Node one.

---

## Packages

| Package | Level | Role |
|---|---|---|
| `Pottmayer.Tars.Security.Totp.Abstractions` | Abstractions | `ITotpService`, `ITotpEngine`, `ITotpCredentialStore`, the records, `TotpErrors` |
| `Pottmayer.Tars.Security.Totp` | Runtime | `TotpService`, `TotpRules` (step, URI, recovery code hash), `TotpOptions` (`.Options`) and its validation, DI |
| `Pottmayer.Tars.Security.Totp.OtpNet` | Adapter | `OtpNetTotpEngine` over [Otp.NET](https://github.com/kspearrin/Otp.NET) |

The engine does only the RFC 6238 arithmetic: `GenerateSecret()` and `ComputeCode(secret, step)`. The service keeps
everything else: the pending enrollment, the window of one step each way, no replay, recovery codes, and the secret
as protected data. Another library, or an engine of our own, only implements those two methods.

## Flows

```
Enrollment (signed in)                               Second factor (after the password)
 BeginEnrollmentAsync(userId, "ana@example.com")      VerifyAsync(userId, code)
   → secret + otpauth:// URI (show as a QR code)        → TotpVerification (Totp | RecoveryCode)
 ConfirmEnrollmentAsync(userId, code from the app)      or Tars.Totp.InvalidCode
   → 10 recovery codes, shown once
```

- **Replay**: a code is refused when its step is not after the last accepted one, so a code seen over a shoulder
  can't be used again, not even the one that confirmed the enrollment.
- **Recovery codes**: `XXXXX-XXXXX`, one use each, stored as SHA-256. `VerifyAsync` takes them too (anything that
  isn't 6 digits); `RegenerateRecoveryCodesAsync` replaces them.
- **Disable and regenerate** don't ask for a code themselves: call `VerifyAsync` first.
- **Where it fits**: after the password, the application keeps a short-lived "MFA pending" ticket and issues tokens
  only after `VerifyAsync`. A passkey is already two factors, so it usually skips this step.

## The store

`ITotpCredentialStore` is the application's table. Two operations must be atomic, so two requests with the same code
can't both pass:

- `TryRecordStepAsync`: `UPDATE ... SET last_used_step = @step WHERE user_id = @id AND (last_used_step IS NULL OR last_used_step < @step)`,
  true when a row changed.
- `TryConsumeRecoveryCodeAsync`: `UPDATE ... SET used_at = @now WHERE user_id = @id AND hash = @hash AND used_at IS NULL`.

## Registration

```csharp
builder.AddTarsTotpOptions();                        // Tars:Security:Totp — Issuer, RecoveryCodeCount
builder.Services
    .AddSingleton(TimeProvider.System)               // TotpService needs a clock
    .AddTarsTotp()                                   // TotpService
    .AddTarsTotpOtpNet()                             // the engine
    .AddTarsSecretProtector()                        // the secret at rest (Tars:Security:DataProtection)
    .AddScoped<ITotpCredentialStore, MyTotpStore>();
```

```json
{ "Tars": { "Security": { "Totp": { "Issuer": "Pandora" } } } }
```

## Errors

| Code | Type | When |
|---|---|---|
| `Tars.Totp.NotEnabled` | validation | no enabled TOTP (or no pending enrollment to confirm) |
| `Tars.Totp.AlreadyEnabled` | conflict | beginning an enrollment while enabled |
| `Tars.Totp.InvalidCode` | unauthorized | wrong, expired or replayed code; unknown or used recovery code |

The vectors in `spec/conformance/totp.json` run in `Security.Tests.Unit` (RFC 6238 codes, URIs, drift and replay,
recovery code hashes).
