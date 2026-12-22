import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { IdentityEndpoints } from './endpoints/options.js'

/** A Fetch API request from a Node one; a body a parser already read (`express.json()`) is sent again as JSON. */
export function toRequest(req: IncomingMessage & { originalUrl?: string; body?: unknown }): Request {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  const method = req.method ?? 'GET'
  const init: RequestInit & { duplex?: 'half' } = { method, headers }

  if (method !== 'GET' && method !== 'HEAD') {
    if (req.body !== undefined) init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body)
    else Object.assign(init, { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' })
  }

  return new Request(new URL(req.originalUrl ?? req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`), init)
}

/** Writes a Fetch API response to a Node one, every `Set-Cookie` kept. */
export async function sendResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string | string[]> = Object.fromEntries(response.headers)
  const cookies = response.headers.getSetCookie()
  if (cookies.length) headers['set-cookie'] = cookies
  res.writeHead(response.status, headers).end(Buffer.from(await response.arrayBuffer()))
}

/**
 * Middleware in the `(req, res, next)` shape (Express, NestJS, `node:http`): answers the identity routes and passes
 * every other request on. Mount it after `tarsUser`.
 */
export const identityMiddleware =
  (identity: IdentityEndpoints) =>
  (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void): void =>
    void identity.handle(toRequest(req)).then((response) => (response ? sendResponse(res, response) : next()), next)
