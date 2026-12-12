import type { AddressInfo } from 'node:net'
import express from 'express'
import { it } from 'vitest'
import { tarsEnvelope, tarsErrors, tarsNotFound, useTarsJson } from '../src/express.js'
import { checkAdapter, handlers } from './scenario.js'

it('express', async () => {
  const app = express()
  useTarsJson(app)
  app.use(express.json())
  app.get('/typed/:type', (req) => handlers.typed(req.params.type))
  app.get('/boom', () => handlers.boom())
  app.post('/orders', async (req, res) => void res.status(201).json(await handlers.order(req.body)))
  app.get('/big', (_req, res) => void res.json(handlers.big()))
  app.get('/plain', (_req, res) => void res.json(handlers.item()))
  const env = express.Router().use(tarsEnvelope())
  env.get('/item', (_req, res) => void res.json(handlers.item()))
  env.get('/none', (_req, res) => void res.status(204).end())
  env.get('/fail', () => handlers.fail())
  app.use('/env', env)
  app.use(tarsNotFound())
  app.use(tarsErrors())

  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  try {
    await checkAdapter(`http://localhost:${(server.address() as AddressInfo).port}`)
  } finally {
    server.close()
  }
})
