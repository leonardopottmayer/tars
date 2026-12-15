import type { IncomingMessage, ServerResponse } from 'node:http'
import { PROBLEM_CONTENT_TYPE, problemFor } from '@leonardopottmayer/tars-core'
import { requireTenant, resolveTenant, runWithTenant, type TenantResolution } from './index.js'

const header = (req: IncomingMessage) => (name: string) => {
  const value = req.headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

/**
 * Middleware in the `(req, res, next)` shape: Express, NestJS and a plain `node:http` server. Runs the rest of the
 * request as its tenant; sources that disagree are answered with a 403 `Tars.TenantMismatch`. Mount after `tarsUser`
 * when the token is a source.
 */
export function tarsTenant(resolution: TenantResolution) {
  return (req: IncomingMessage & { originalUrl?: string }, res: ServerResponse, next: (error?: unknown) => void): void => {
    resolveTenant(resolution, { header: header(req), host: req.headers.host }).then(
      (found) => runWithTenant(found, () => next()),
      (error: unknown) => {
        const body = problemFor(error, { instance: (req.originalUrl ?? req.url)?.split('?')[0] })
        res.writeHead(body.status, { 'content-type': PROBLEM_CONTENT_TYPE }).end(JSON.stringify(body))
      },
    )
  }
}

/** On a route or router that needs a tenant: a 400 `Tars.TenantRequired` without one, through your error handler. */
export const tenantRequired = (_req: unknown, _res: unknown, next: (error?: unknown) => void): void => {
  try {
    requireTenant()
    next()
  } catch (error) {
    next(error)
  }
}
