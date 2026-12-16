# TOTP (v1, draft)

A second factor from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password...): time-based
one-time passwords, RFC 6238. This contract fixes what an app shows the user, how a code is checked and what is
stored, so a user enrolled through one implementation signs in through the other.

## Parameters

SHA-1, 6 digits, a 30-second step: the values every authenticator app assumes (RFC 6238's defaults). The **step** of
an instant is `floor(unix seconds / 30)`.

## The secret

- 20 random bytes (160 bits, RFC 4226's recommendation), written in Base32 (RFC 4648) uppercase without padding: 32
  characters. The user sees it once, to type it in when the QR code can't be scanned.
- Stored encrypted as [protected data](protected-data.md) with the context `tars.totp.{userId}`, so a secret copied
  to another user's row does not decrypt.

## The enrollment URI

What the QR code holds (Google's Key Uri Format):

```
otpauth://totp/{issuer}:{account}?secret={secret}&issuer={issuer}&algorithm=SHA1&digits=6&period=30
```

`issuer` is the application's name and `account` the user's login (an e-mail). Both are percent-encoded except the
RFC 3986 unreserved characters (`A-Z a-z 0-9 - . _ ~`): a space is `%20`, `@` is `%40`.

## Enrollment

1. **Begin**: a new secret is stored as pending, replacing any pending one; the user gets the secret and the URI.
   A user whose TOTP is already enabled can't begin again before disabling it.
2. **Confirm**: the user types a code from the app. When it verifies, the TOTP is enabled, the code's step is
   recorded, and the recovery codes are issued.

## Verifying a code

1. Spaces are removed. What is not exactly 6 digits is tried as a recovery code instead.
2. The code is compared, in constant time, with the codes of the current step and of one step before and after
   (clock drift). The matching step is kept.
3. **No replay** (RFC 6238, section 5.2): the step must be greater than the last step recorded for the user. Recording
   it is atomic, so two requests with the same code can't both pass.

## Recovery codes

- 10 codes, each 10 characters of the Base32 alphabet (`A-Z 2-7`), shown as `XXXXX-XXXXX`, once.
- Stored as the lowercase hex SHA-256 of the **normalized** code: uppercase, without `-` and spaces. So
  `abcde-fghij` and `ABCDEFGHIJ` are the same code.
- Each works once: consuming it is atomic. Issuing new codes discards the old ones.

## Errors

| Code | Type | When |
|---|---|---|
| `Tars.Totp.NotEnabled` | validation | verifying, or confirming, for a user without TOTP (or without a pending enrollment) |
| `Tars.Totp.AlreadyEnabled` | conflict | beginning an enrollment while TOTP is enabled |
| `Tars.Totp.InvalidCode` | unauthorized | the code is wrong, expired, replayed, or an unknown or used recovery code |

Vectors: [`conformance/totp.json`](conformance/totp.json): RFC 6238's SHA-1 codes, URIs, verification with drift and
replay, recovery code hashes.
