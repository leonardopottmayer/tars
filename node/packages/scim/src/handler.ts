import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Authenticator } from '@leonardopottmayer/tars-user-context'
import { get } from './attributes.js'
import { scimDiscovery } from './discovery.js'
import { ScimError } from './errors.js'
import { SCHEMAS } from './schemas.js'
import type { ScimService } from './service.js'
import { strip } from './to-json.js'

export const SCIM_CONTENT_TYPE = 'application/scim+json'

export interface ScimHandlerOptions {
  /** Who calls: the directory's access token. Default scope required: `scim`. */
  authenticate: Authenticator
  /** Default `/scim/v2`. */
  basePath?: string
  /** The scope a caller needs. Default `scim`. */
  scope?: string
}

/**
 * The SCIM endpoints of spec/scim.md in the `(req, res, next)` shape (Express, `node:http`): requests outside
 * `basePath` go to `next`. Errors are the SCIM error body.
 */
export function scimHandler(service: ScimService, { authenticate, basePath = '/scim/v2', scope = 'scim' }: ScimHandlerOptions) {
  const base = basePath.replace(/\/$/, '')
  return async (req: IncomingMessage, res: ServerResponse, next?: () => void) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return next?.()

    const write = (status: number, body?: unknown) => {
      const location = status === 201 ? (get(get(body, 'meta'), 'location') as string | undefined) : undefined
      res.writeHead(status, body === undefined ? {} : { 'content-type': SCIM_CONTENT_TYPE, ...(location ? { location } : {}) })
      res.end(body === undefined ? undefined : JSON.stringify(body))
    }

    try {
      let user
      try {
        user = await authenticate((name) => [req.headers[name.toLowerCase()]].flat()[0])
      } catch {
        user = undefined
      }

      if (!user) throw new ScimError(401, undefined, 'A bearer token is required.')
      if (!user.scopes.includes(scope)) throw new ScimError(403, undefined, `The token needs the ${scope} scope.`)

      const proto = [req.headers['x-forwarded-proto']].flat()[0] ?? ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http')
      const baseUrl = `${proto}://${req.headers.host}${base}`
      const [, collection, id, extra] = url.pathname.slice(base.length).split('/')
      const q = url.searchParams
      const num = (name: string) => (q.has(name) ? Number(q.get(name)) : undefined)
      const body = async () => {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)

        try {
          return JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          throw new ScimError(400, 'invalidSyntax', 'The body is not JSON.')
        }
      }

      const resource = collection === 'Users' ? 'User' : collection === 'Groups' ? 'Group' : undefined
      const m = req.method

      if (extra === undefined && resource) {
        const s = service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
        if (id === undefined && m === 'GET') return write(200, await s[`list${resource}s`]!(q.get('filter') ?? undefined, num('startIndex'), num('count'), baseUrl))
        if (id === undefined && m === 'POST') return write(201, await s[`create${resource}`]!(await body(), baseUrl))
        if (id !== undefined && m === 'GET') return write(200, await s[`get${resource}`]!(id, baseUrl))
        if (id !== undefined && m === 'PUT') return write(200, await s[`replace${resource}`]!(id, await body(), baseUrl))
        if (id !== undefined && m === 'PATCH') return write(200, await s[`patch${resource}`]!(id, await body(), baseUrl))
        if (id !== undefined && m === 'DELETE') return write(204, await s[`delete${resource}`]!(id))
      }

      if (m === 'GET' && id === undefined) {
        if (collection === 'ServiceProviderConfig') return write(200, scimDiscovery.serviceProviderConfig(baseUrl))
        if (collection === 'ResourceTypes') return write(200, scimDiscovery.resourceTypes(baseUrl))
        if (collection === 'Schemas') return write(200, scimDiscovery.schemas(baseUrl))
      }

      throw new ScimError(404, undefined, 'No such SCIM endpoint.')
    } catch (error) {
      if (!(error instanceof ScimError)) throw error
      write(error.status, strip({ schemas: [SCHEMAS.error], status: String(error.status), scimType: error.scimType, detail: error.message }))
    }
  }
}
