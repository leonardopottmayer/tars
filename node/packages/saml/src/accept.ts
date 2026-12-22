import type { TarsAdapter } from '@leonardopottmayer/tars-identity-provider-oidc-provider'
import { REQUEST_LIFETIME } from './constants.js'
import type { SamlOptions, SamlServiceProvider } from './options.js'
import type { SamlAuthnRequest } from './requests.js'
import { defaultAcs } from './service-providers.js'

export function requestAcceptor(
  options: Pick<SamlOptions, 'wantAuthnRequestsSigned'>,
  { sps, ssoUrl, seen, now }: { sps: Map<string, SamlServiceProvider>; ssoUrl: string; seen: TarsAdapter; now: () => number },
) {
  /** Checks an accepted-or-not request; anything wrong here is refused on a page, never posted to an ACS URL not yet trusted. */
  const accept = async (request: SamlAuthnRequest, signatureValid: (sp: SamlServiceProvider) => boolean) => {
    const sp = sps.get(request.issuer)
    if (!sp) throw new Error('unknown service provider')

    const acs = request.assertionConsumerServiceUrl !== undefined
      ? sp.assertionConsumerServices.find((a) => a.url === request.assertionConsumerServiceUrl)
      : request.assertionConsumerServiceIndex !== undefined
        ? sp.assertionConsumerServices.find((a) => a.index === request.assertionConsumerServiceIndex)
        : defaultAcs(sp)

    if (!acs) throw new Error('unknown Assertion Consumer Service')
    if (request.destination !== undefined && request.destination !== ssoUrl) throw new Error('wrong Destination')
    if (Math.abs(now() - request.issueInstant.getTime()) > REQUEST_LIFETIME * 1000) throw new Error('IssueInstant out of range')
    if ((sp.requireSignedRequests || options.wantAuthnRequestsSigned) && !signatureValid(sp)) throw new Error('missing or invalid signature')
    // Atomic: of two racing copies of one request, one is accepted. A copy older than the lifetime was refused above.
    if (!(await seen.insertOnce(`${request.issuer}:${request.id}`, {}, REQUEST_LIFETIME * 2))) throw new Error('replayed request')

    return { sp, acs: acs.url }
  }
  return accept
}
