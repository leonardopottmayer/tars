import { Readable } from 'node:stream'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { headerFields, type WebhookDecision, type WebhookReceiver } from './index.js'

const RAW = Symbol('tars.webhooks.raw')
const DECISION = Symbol('tars.webhooks.decision')
type Tracked = FastifyRequest & { [RAW]?: Buffer; [DECISION]?: WebhookDecision }

/**
 * Receives webhooks from `source` on a Fastify route: `app.post('/hooks/acme', { ...webhookHooks(receiver, 'acme') }, handler)`.
 * They keep the raw body, verify before the handler, answer a duplicate 204, and release the id when the answer is
 * not 2xx. A failed verification is thrown, for tars-http's `tarsHttp` to answer 401.
 */
export function webhookHooks(receiver: WebhookReceiver, source: string) {
  return {
    async preParsing(request: FastifyRequest, _reply: FastifyReply, payload: NodeJS.ReadableStream) {
      const chunks: Buffer[] = []
      for await (const chunk of payload) chunks.push(Buffer.from(chunk as Buffer))
      const raw = Buffer.concat(chunks)
      ;(request as Tracked)[RAW] = raw
      return Object.assign(Readable.from([raw]), { receivedEncodedLength: raw.length })
    },
    async preHandler(request: FastifyRequest, reply: FastifyReply) {
      const decision = await receiver.begin(source, {
        method: request.method,
        url: `${request.protocol}://${request.host}${request.url}`,
        headers: headerFields(request.raw.rawHeaders),
        body: (request as Tracked)[RAW] ?? new Uint8Array(),
      })

      if (decision.action === 'duplicate') return reply.code(204).send()

      ;(request as Tracked)[DECISION] = decision
    },
    async onResponse(request: FastifyRequest, reply: FastifyReply) {
      const decision = (request as Tracked)[DECISION]
      if (decision?.action === 'run') await decision.finish(reply.statusCode >= 200 && reply.statusCode <= 299)
    },
  }
}
