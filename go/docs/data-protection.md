# Data protection

```go
p, err := dataprotection.New(map[string]string{"v1": os.Getenv("KEY_V1"), "v2": os.Getenv("KEY_V2")}, "v2")
stored := p.Protect(refreshToken, "identity.refresh_tokens.token")
plain, err := p.Unprotect(stored, "identity.refresh_tokens.token")
```

AES-256-GCM with a random 12-byte nonce, bound to a context string (the GCM additional data), written
`{version}.{base64(nonce ‖ ciphertext ‖ tag)}` as spec/protected-data.md says: a value written by .NET or Node reads
here and the other way round. Keys are 32 bytes of base64 under a version label; new values use the active one, and a
value decrypts with the key its prefix names, so rotation is adding a key and switching `active`. Every failure wraps
`dataprotection.ErrUnprotect`.
