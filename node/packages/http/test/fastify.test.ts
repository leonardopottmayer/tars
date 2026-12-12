import Fastify from 'fastify'
import { it } from 'vitest'
import { tarsEnvelope, tarsHttp } from '../src/fastify.js'
import { checkAdapter, handlers } from './scenario.js'

it('fastify', async () => {
  const app = Fastify()
  await app.register(tarsHttp)
  app.get<{ Params: { type: string } }>('/typed/:type', async (req) => handlers.typed(req.params.type))
  app.get('/boom', async () => handlers.boom())
  app.post('/orders', async (req, reply) => reply.code(201).send(await handlers.order(req.body)))
  app.get('/big', async () => handlers.big())
  app.get('/plain', async () => handlers.item())
  await app.register(
    async (scope) => {
      await scope.register(tarsEnvelope)
      scope.get('/item', async () => handlers.item())
      scope.get('/none', async (_req, reply) => reply.code(204).send())
      scope.get('/fail', async () => handlers.fail())
    },
    { prefix: '/env' },
  )
  await app.listen({ port: 0 })
  try {
    await checkAdapter(`http://localhost:${app.server.address() && (app.server.address() as { port: number }).port}`)
  } finally {
    await app.close()
  }
})
