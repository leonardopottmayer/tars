import type { IncomingHttpHeaders } from 'node:http'
import { PROBLEM_CONTENT_TYPE, problemFor } from '@leonardopottmayer/tars-core'
import { requireTenant, resolveTenant, runWithTenant, type TenantResolution } from './index.js'

// Structural types, so the package needs no dependency on fastify.
interface FastifyLike {
  addHook(
    name: 'onRequest',
    hook: (
      request: { headers: IncomingHttpHeaders; url: string },
      reply: { code(status: number): unknown; header(name: string, value: string): unknown; send(body: string): unknown },
      done: (error?: Error) => void,
    ) => void,
  ): unknown
}

/**
 * Fastify plugin: `app.register(tarsTenant, { sources: [...] })`, after tars-user-context's `tarsUser` when the token is
 * a source. Runs every route as its request's tenant; sources that disagree are answered with a 403.
 */
export function tarsTenant(app: FastifyLike, resolution: TenantResolution, done: () => void): void {
  app.addHook('onRequest', (request, reply, next) => {
    const header = (name: string) => {
      const value = request.headers[name.toLowerCase()]
      return Array.isArray(value) ? value[0] : value
    }
    resolveTenant(resolution, { header, host: request.headers.host }).then(
      (found) => runWithTenant(found, () => next()),
      (error: unknown) => {
        const body = problemFor(error, { instance: request.url.split('?')[0] })
        reply.code(body.status)
        reply.header('content-type', PROBLEM_CONTENT_TYPE)
        reply.send(JSON.stringify(body))
      },
    )
  })
  done()
}

Object.assign(tarsTenant, { [Symbol.for('skip-override')]: true })

/** `{ preHandler: tenantRequiredHook }` on a route that needs a tenant: a 400 `Tars.TenantRequired` without one. */
export const tenantRequiredHook = async (): Promise<void> => void requireTenant()
