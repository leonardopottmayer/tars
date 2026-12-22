import { createHash } from 'node:crypto'

/** The model consents are kept under, by `{subject} {client_id}`, as `{ scopes }`. */
export const CONSENT_MODEL = 'TarsConsent'

export const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token'
export const INTERACTIONS = /^\/connect\/interactions\/([^/]+)(?:\/(login|consent|abort))?$/
export const OIDC_SCOPES = ['openid', 'offline_access', 'profile', 'email']
export const CLAIMS: Record<string, string[]> = {
  openid: ['sub'],
  profile: ['name', 'given_name', 'family_name', 'preferred_username', 'picture', 'locale', 'zoneinfo', 'updated_at'],
  email: ['email', 'email_verified'],
}
// panva's interaction ids are nanoids; the spec's are 32 hex characters, derived here so there is nothing to keep.
export const interactionId = (uid: string) => createHash('sha256').update(uid).digest('hex').slice(0, 32)
export const STANDARD_SCOPES: Record<string, string> = {
  openid: 'Sign you in',
  offline_access: 'Stay connected when you are away',
  profile: 'Your name and profile',
  email: 'Your email address',
}
