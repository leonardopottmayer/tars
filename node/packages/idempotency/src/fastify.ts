import { Readable } from 'node:stream'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { type Idempotency, type IdempotencyDecision, REPLAYED_HEADER } from './index.js'

type Finish = Extract<IdempotencyDecision, { action: 'run' }>['finish']
const RAW = Symbol('tars.idempotency.raw')
const FINISH = Symbol('tars.idempotency.finish')
type Tracked = FastifyRequest & { [RAW]?: Buffer; [FINISH]?: Finish }

/**
 * Idempotency-Key on a Fastify route: spread the hooks into its options, `app.post('/orders', { ...idempotencyHooks(engine) }, handler)`.
 * They keep the raw body, decide before the handler, and keep the response as it is sent. Refusals are thrown, for
 * tars-http's `tarsHttp` to answer; the user and tenant must be set before (in `onRequest`).
 */
export function idempotencyHooks(engine: Idempotency, { required = true }: { required?: boolean } = {}) {
  return {
    async preParsing(request: FastifyRequest, _reply: FastifyReply, payload: NodeJS.ReadableStream) {
      const chunks: Buffer[] = []
      for await (const chunk of payload) chunks.push(Buffer.from(chunk as Buffer))
      const raw = Buffer.concat(chunks)
      ;(request as Tracked)[RAW] = raw
      return Object.assign(Readable.from([raw]), { receivedEncodedLength: raw.length })
    },
    async preHandler(request: FastifyRequest, reply: FastifyReply) {
      const header = request.headers['idempotency-key']
      const decision = await engine.begin({
        method: request.method,
        target: request.url,
        body: (request as Tracked)[RAW] ?? '',
        header: Array.isArray(header) ? header[0] : header,
        required,
      })

      if (decision.action === 'replay') {
        const { status, contentType, location, body } = decision.response
        reply.code(status).header(REPLAYED_HEADER, 'true')
        if (contentType) reply.header('content-type', contentType)
        if (location) reply.header('location', location)
        return reply.send(Buffer.from(body))
      }

      if (decision.action === 'run') (request as Tracked)[FINISH] = decision.finish
    },
    async onSend(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
      const finish = (request as Tracked)[FINISH]
      if (!finish) return payload

      // ponytail: a streamed answer is not kept; the key is released and a retry runs again.
      const body = typeof payload === 'string' ? Buffer.from(payload) : Buffer.isBuffer(payload) ? payload : payload == null ? Buffer.alloc(0) : undefined
      const contentType = reply.getHeader('content-type')
      const location = reply.getHeader('location')

      await finish(
        body && {
          status: reply.statusCode,
          contentType: typeof contentType === 'string' ? contentType : undefined,
          location: typeof location === 'string' ? location : undefined,
          body,
        },
      )

      return payload
    },
  }
}
