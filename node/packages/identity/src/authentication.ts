/** Who signed in, as a sign-in flow resolves it; the issuer turns it into an access token. */
export interface AuthenticationResult {
  /** `sub`: the user id. */
  subject: string
  /** The application's own claims (`tenant_key`, `scope`, …). They can't replace the claims Tars sets. */
  claims?: Record<string, unknown>
  /** `sv`: the session version, when sign-out raises it to end every session (`revocationCheck`). */
  sessionVersion?: number
}
