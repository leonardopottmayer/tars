import { PROBLEM_CONTENT_TYPE, problemFor } from '@leonardopottmayer/tars-core'
import { DISCOVERY_PATH, JWKS_PATH, type TokenIssuer } from '../token-issuer.js'
import { tokenDelivery } from './delivery.js'
import type { IdentityEndpoints, IdentityEndpointsOptions } from './options.js'
import { json } from './requests.js'
import { sessionRoutes } from './session.js'
import { signInRoutes } from './sign-in.js'

/**
 * The sign-in endpoints of .NET's `MapTarsIdentityEndpoints`, same paths and bodies, as a Fetch API handler: sign-in
 * by password, API key and magic link, refresh and sign-out, each only when its flow is configured, plus discovery and
 * the JWKS. Mount it after the user context (sign-out needs the user); rate-limit the paths with your framework.
 */
export function identityEndpoints(options: IdentityEndpointsOptions): IdentityEndpoints {
  const { issuer, basePath = '/identity' } = options
  const delivery = tokenDelivery(options)
  const base = basePath.replace(/\/$/, '')

  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const post = (path: string, handler: (request: Request) => Promise<Response>) => routes.set(`POST ${base}/${path}`, handler)

  signInRoutes(options, post, delivery)
  sessionRoutes(options, post, delivery)

  let discovery: ReturnType<TokenIssuer['discovery']> | undefined
  try {
    discovery = options.discovery === false ? undefined : issuer.discovery()
  } catch (error) {
    if (options.discovery) throw error
  }

  if (discovery) {
    const path = new URL(discovery.issuer).pathname.replace(/\/$/, '')
    const doc = discovery
    routes.set(`GET ${path}${DISCOVERY_PATH}`, async () => json(doc))
    routes.set(`GET ${path}${JWKS_PATH}`, async () => {
      const response = json(issuer.jwks())
      response.headers.set('content-type', 'application/jwk-set+json')
      return response
    })
  }

  return {
    routes: [...routes.keys()].map((key) => {
      const [method, path] = key.split(' ') as ['GET' | 'POST', string]
      return { method, path }
    }),
    async handle(request) {
      const { pathname } = new URL(request.url)
      const route = routes.get(`${request.method} ${pathname}`)
      if (!route) return undefined

      try {
        return await route(request)
      } catch (error) {
        const problem = problemFor(error, { instance: pathname })
        const headers = new Headers({ 'content-type': PROBLEM_CONTENT_TYPE })
        if (problem.status === 401) headers.set('www-authenticate', 'Bearer')
        return new Response(JSON.stringify(problem), { status: problem.status, headers })
      }
    },
  }
}
