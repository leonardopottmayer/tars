import type { FastifyInstance } from 'fastify'
import type { Health } from './index.js'

/** `/health/live` and `/health/ready` on Fastify: `healthRoutes(app, engine)`. */
export function healthRoutes(app: FastifyInstance, engine: Health, { livePath = '/health/live', readyPath = '/health/ready' } = {}): void {
  for (const [path, probe] of [[livePath, engine.live], [readyPath, engine.ready]] as const)
    app.get(path, async (_request, reply) => {
      const { status, headers, body } = await probe()
      return reply.code(status).headers(headers).send(body)
    })
}
