import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { identityProvider } from '@leonardopottmayer/tars-identity-provider-oidc-provider'
import { SAML_NAME_ID_FORMATS, samlClients, samlIdentityProvider, type SamlServiceProvider } from '@leonardopottmayer/tars-saml'
import { type Authenticator, userFromClaims } from '@leonardopottmayer/tars-user-context'

/** The names the .NET example (dotnet/examples/Pottmayer.Tars.Examples.IdentityProvider) has in appsettings.json. */
export const settings = {
  /** The client of this provider that stands for an app of the .NET side, and the API its tokens are for. */
  client: { id: 'dotnet-app', redirectUri: 'https://dotnet-app.example/cb', resource: 'https://dotnet-api.example' },
  /** The .NET example's SAML SP. */
  spEntityId: 'https://dotnet-sp.example/saml',
}

// The example's sign-in is a header, X-Example-User: the user named there is signed in. Never do this in an
// application; it stands for the application's login page.
const exampleUser: Authenticator = async (header) => {
  const sub = header('x-example-user')
  return sub ? userFromClaims({ sub, client_id: 'example', iat: Math.floor(Date.now() / 1000), amr: ['pwd'] }) : undefined
}
const findAccount = async (sub: string) => ({ email: `${sub}@example.com`, email_verified: true, name: `User ${sub}` })

/**
 * An OpenID Connect provider and a SAML identity provider at `issuer`, whose SAML SP is the .NET example's (its ACS
 * at `dotnetBase/sp/acs`). Example keys: the token key is new on every start, the SAML key and certificate are in
 * this folder. Never reuse them.
 */
export async function createApp(issuer: string, dotnetBase: string) {
  const serviceProviders: SamlServiceProvider[] = [
    {
      entityId: settings.spEntityId,
      assertionConsumerServices: [{ url: `${dotnetBase}/sp/acs`, index: 0 }],
      nameIdFormat: SAML_NAME_ID_FORMATS.emailAddress,
      attributes: { email: 'email', name: 'name' },
    },
  ]
  const { provider, handler } = await identityProvider({
    issuer,
    signingKey: { kid: 'example', privateKeyPem: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string },
    cookieKeys: ['example-only-cookie-key-do-not-use'],
    loginUrl: 'https://app.example/login',
    consentUrl: 'https://app.example/consent',
    deviceUrl: 'https://app.example/device',
    authenticate: exampleUser,
    findAccount,
    resources: [{ uri: settings.client.resource, scopes: [] }],
    clients: [
      { client_id: settings.client.id, redirect_uris: [settings.client.redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] },
      ...samlClients(issuer, serviceProviders),
    ],
  })
  const saml = samlIdentityProvider({
    provider,
    issuer,
    findAccount,
    signingCertificatePem: readFileSync(new URL('saml.crt', import.meta.url), 'utf8'),
    signingKeyPem: readFileSync(new URL('saml.key', import.meta.url), 'utf8'),
    serviceProviders,
  })
  return (req: IncomingMessage, res: ServerResponse) => void saml(req, res, () => handler(req, res))
}
