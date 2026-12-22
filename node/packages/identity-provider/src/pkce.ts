import { timingSafeEqual } from 'node:crypto'
import { base64url, sha256 } from './hashing.js'

/** PKCE (RFC 7636) with `S256`, the only method spec/identity-provider.md accepts. */
export const pkce = {
  /** Whether the verifier is 43 to 128 characters of `A-Z a-z 0-9 - . _ ~`. */
  isValidVerifier: (verifier: string | undefined): verifier is string => !!verifier && /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier),
  /** BASE64URL(SHA-256(ASCII(verifier))). */
  challenge: (verifier: string) => base64url(sha256(Buffer.from(verifier, 'ascii'))),
  /** Whether the verifier is valid and answers the challenge, compared in constant time. */
  verify(verifier: string | undefined, challenge: string) {
    if (!pkce.isValidVerifier(verifier)) return false
    const a = Buffer.from(pkce.challenge(verifier))
    const b = Buffer.from(challenge)
    return a.length === b.length && timingSafeEqual(a, b)
  },
}
