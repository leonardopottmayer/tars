# Protected data (v1, draft)

How a secret kept at rest (a refresh token, an OAuth credential, an API key's material) is encrypted, so a value one service stores is read by another, whatever its language. The key lives in configuration, never in the database: a dump of the database alone yields nothing usable.

## Format

```
{version}.{base64(nonce ‖ ciphertext ‖ tag)}
```

| Part | Value |
|---|---|
| `version` | the label of the key that encrypted the value, as configured; it can't contain `.` |
| `nonce` | 12 random bytes, new for every value |
| `ciphertext` | the UTF-8 plaintext encrypted with AES-256-GCM (NIST SP 800-38D) |
| `tag` | the 16-byte GCM authentication tag |

Base64 is the standard alphabet with padding (RFC 4648, section 4).

## Context

A value is bound to a context: a string naming where it is stored, such as `integrations.credentials.42` (table, column or row). The context is the GCM additional authenticated data, as UTF-8; no context is the empty string. A value decrypts only with the context it was bound to, so a ciphertext copied into another row fails instead of revealing its secret there.

## Keys and rotation

- A key is 32 bytes (AES-256), configured as base64 under a stable version label.
- Several keys live side by side. New values use the active one; a value decrypts with the key its prefix names.
- Rotating: add the new key, make it active, re-encrypt old values in the background, and remove the old key once none is left.

## Failures

Unprotecting fails, never returning a partial value, when the prefix is missing, the version is unknown, the payload is not base64 or is shorter than nonce and tag, or the tag doesn't verify (wrong key, wrong context, tampered value).

Vectors: [`conformance/protected-data.json`](conformance/protected-data.json).
