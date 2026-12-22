/** Where the metadata of an issuer (RFC 8414, OpenID Connect Discovery) and of a resource (RFC 9728) are. */
export const metadataUrls = {
  authorizationServer: (issuer: string) => inserted(issuer, '/.well-known/oauth-authorization-server'),
  openIdConfiguration: (issuer: string) => issuer.replace(/\/$/, '') + '/.well-known/openid-configuration',
  protectedResource: (resource: string) => inserted(resource, '/.well-known/oauth-protected-resource'),
}

const inserted = (url: string, wellKnown: string) => {
  const u = new URL(url)
  return `${u.protocol}//${u.host}${wellKnown}${u.pathname.replace(/\/$/, '')}`
}
