import type { IncomingHttpHeaders } from 'node:http'
import type { IdentityEndpoints } from './endpoints/options.js'

// Structural types, so the package needs no dependency on fastify.
interface FastifyLike {
  route(options: {
    method: string
    url: string
    handler: (
      request: { headers: IncomingHttpHeaders; url: string; method: string; body?: unknown },
      reply: { code(status: number): unknown; headers(values: Record<string, string | string[]>): unknown; send(body: Buffer): unknown },
    ) => Promise<unknown>
  }): unknown
}

/** Fastify plugin: `app.register(tarsIdentity, { identity })`, after `tarsUser`. Registers each identity route. */
export function tarsIdentity(app: FastifyLike, options: { identity: IdentityEndpoints }, done: () => void): void {
  for (const route of options.identity.routes)
    app.route({
      method: route.method,
      url: route.path,
      async handler(request, reply) {
        const headers = new Headers()
        for (const [name, value] of Object.entries(request.headers))
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)

        const body = request.body === undefined ? undefined : typeof request.body === 'string' ? request.body : JSON.stringify(request.body)
        const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`)
        const response = (await options.identity.handle(new Request(url, { method: request.method, headers, ...(body === undefined ? {} : { body }) })))!
        const out: Record<string, string | string[]> = Object.fromEntries(response.headers)
        const cookies = response.headers.getSetCookie()
        if (cookies.length) out['set-cookie'] = cookies

        reply.code(response.status)
        reply.headers(out)

        return reply.send(Buffer.from(await response.arrayBuffer()))
      },
    })
  done()
}

Object.assign(tarsIdentity, { [Symbol.for('skip-override')]: true })
