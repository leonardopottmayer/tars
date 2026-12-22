# Passkeys

```go
s := &passkeys.Service{
    Options:     passkeys.Options{RPID: "example.com", RPName: "Example", Origins: []string{"https://example.com"}},
    Credentials: store,                          // the application's passkeys.CredentialStore
    Ceremonies:  &passkeys.MemoryCeremonies{},   // or a shared store when there are several instances
}

c, err := s.BeginRegistration(ctx, passkeys.User{Handle: user.Handle, Name: user.Email, DisplayName: user.Name})
// send c.OptionsJSON to navigator.credentials.create, then:
p, err := s.FinishRegistration(ctx, c.ID, responseJSON, "MacBook")

c, err = s.BeginSignIn(ctx)
// navigator.credentials.get, then:
a, err := s.FinishSignIn(ctx, c.ID, responseJSON) // a.UserHandle is who signed in
```

As spec/passkeys.md says: discoverable credentials, user verification required, attestation `none`, ES256 and RS256,
each ceremony used once within 5 minutes, and a counter that goes back or stays (other than a synced passkey's zero)
fails as a cloned authenticator. Errors: `Tars.Passkey.VerificationFailed` and `Tars.Passkey.UnknownCredential` (401),
`Tars.Passkey.CeremonyNotFound` (422), `Tars.Passkey.CredentialExists` (409). The checks are go-webauthn's protocol
layer (decision 24).
