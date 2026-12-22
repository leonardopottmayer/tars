import type { SignatureAlgorithmCatalog, SignatureKey, SignatureKeyResolver } from '@leonardopottmayer/tars-signatures'
import type { HttpSignatureMessage } from './message.js'

/** What a verifier requires of a signature. */
export interface HttpSignatureVerificationPolicy {
  /** The label of the signature to check. */
  label: string
  /** Components the signature must cover, written as in `signature-input`. */
  requiredComponents?: string[]
  /** How far `created` may be from now, before or after. Default 5 minutes. */
  toleranceMs?: number
  /** The algorithms accepted; undefined accepts every one in the catalog. */
  allowedAlgorithms?: string[]
  /** The keys trusted for this check; undefined uses the verifier's. */
  keys?: SignatureKeyResolver
}

/** `valid`; `invalid`: missing, malformed, unknown, not allowed or not verifying; `out-of-time`: outside the window. */
export type HttpSignatureOutcome = 'valid' | 'invalid' | 'out-of-time'

export interface HttpSignatureVerification {
  outcome: HttpSignatureOutcome
  reason?: string
  /** The key that verified it. */
  key?: SignatureKey
}

/** Verifies an RFC 9421 signature carried by an HTTP message. */
export interface HttpMessageVerifier {
  /**
   * Checks the signature labelled `policy.label` against the policy, and the body against `content-digest` when that
   * field is covered.
   */
  verify(message: HttpSignatureMessage, body: Uint8Array, policy: HttpSignatureVerificationPolicy): Promise<HttpSignatureVerification>
}

export interface HttpMessageVerifierDeps {
  algorithms: SignatureAlgorithmCatalog
  /** The keys the application trusts, unless a policy brings its own. */
  keys?: SignatureKeyResolver
  /** The clock, in milliseconds. Default `Date.now`. */
  now?: () => number
}
