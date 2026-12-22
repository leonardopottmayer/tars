export const SAML_NAME_ID_FORMATS = {
  persistent: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  emailAddress: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  unspecified: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
} as const

export const PATHS = { metadata: '/saml/metadata', sso: '/saml/sso', callback: '/saml/callback' }
export const STATUS = 'urn:oasis:names:tc:SAML:2.0:status:'
export const CONTEXTS = {
  password: 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport',
  unspecified: 'urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified',
}
export const RESPONSE_LIFETIME = 300
export const CLOCK_SKEW = 60
export const REQUEST_LIFETIME = 180
