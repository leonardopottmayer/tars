import { Router } from 'express'
import type { Health } from './index.js'

/** `/health/live` and `/health/ready` on Express (NestJS: `app.use(healthRouter(engine))`). Mount before authentication. */
export function healthRouter(engine: Health, { livePath = '/health/live', readyPath = '/health/ready' } = {}): Router {
  const router = Router()
  for (const [path, probe] of [[livePath, engine.live], [readyPath, engine.ready]] as const)
    router.get(path, async (_req, res) => {
      const { status, headers, body } = await probe()
      res.status(status).set(headers).send(body)
    })

  return router
}
