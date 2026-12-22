import type { ConfiguredClient } from '@leonardopottmayer/tars-identity-provider-oidc-provider'
import { PATHS } from './constants.js'
import type { SamlServiceProvider } from './options.js'

/**
 * The provider clients the service providers sign in through: add them to `identityProvider`'s `clients`. Each is
 * first-party (an SP is configured by the application, which decided for its users: no consent screen).
 */
export const samlClients = (issuer: string, serviceProviders: SamlServiceProvider[]): ConfiguredClient[] =>
  serviceProviders.map((sp) => ({
    client_id: sp.entityId,
    client_name: sp.displayName ?? sp.entityId,
    redirect_uris: [issuer + PATHS.callback],
    response_types: ['code'],
    grant_types: ['authorization_code'],
    token_endpoint_auth_method: 'none',
    first_party: true,
  }))

export const defaultAcs = (sp: SamlServiceProvider) => sp.assertionConsumerServices.find((a) => a.isDefault) ?? sp.assertionConsumerServices[0]!
