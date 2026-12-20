# TOTP

```go
s := &totp.Service{Store: store, Protector: protector, Issuer: "Tars"}

e, err := s.BeginEnrollment(ctx, user.ID, user.Email) // show e.URI as a QR code
codes, err := s.ConfirmEnrollment(ctx, user.ID, code) // the recovery codes, shown once
method, err := s.Verify(ctx, user.ID, code)           // a 6-digit code or a recovery code
```

RFC 6238 as spec/totp.md says: SHA-1, 6 digits, 30-second steps, one step of drift either way, and a step is never
accepted twice (`Store.TryRecordStep` must be a conditional update). The secret is stored protected under
`totp.ProtectionContext(userID)`; recovery codes (`XXXXX-XXXXX`) are stored as the SHA-256 of the code without
separators, upper case, and each works once. Errors: `Tars.Totp.InvalidCode` (401), `Tars.Totp.NotEnabled` (422),
`Tars.Totp.AlreadyEnabled` (409).

`totp.Store` is the application's: a table with the user id, the protected secret, the confirmation time and the last
used step, and one with the recovery code hashes.
