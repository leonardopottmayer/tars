import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { memoryCache } from '@leonardopottmayer/tars-caching'
import { secretProtector } from '@leonardopottmayer/tars-data-protection'
import { nodeSqliteDatabase } from '@leonardopottmayer/tars-data-sql/sqlite'
import { tarsErrors } from '@leonardopottmayer/tars-http/express'
import { httpMessageSigner, httpMessageVerifier } from '@leonardopottmayer/tars-http-signatures'
import { inMemoryKeyResolver, signatureAlgorithmCatalog } from '@leonardopottmayer/tars-signatures'
import {
  cacheDuplicateStore,
  httpSignatureWebhookSigner,
  httpSignatureWebhookVerifier,
  httpWebhookSender,
  protectionContext,
  standardWebhookSigner,
  standardWebhookVerifier,
  type WebhookScheme,
  webhookDispatcher,
  webhookReceiver,
} from '@leonardopottmayer/tars-webhooks'
import { keepRawBody, webhook } from '@leonardopottmayer/tars-webhooks/express'
import { sqlWebhooks } from '@leonardopottmayer/tars-webhooks-sql'
import express from 'express'

/** The settings the .NET example has in appsettings.json, so the two can send to each other. */
export const settings = {
  protectionKey: 'ZXhhbXBsZS1vbmx5LWtleS1kby1ub3QtdXNlLWl0ISE=',
  standardSecret: 'whsec_ZXhhbXBsZS1zdGFuZGFyZC1zZWNyZXQtMzItYnl0ZXM=',
  rfcKey: { id: 'example-rfc-key', secret: 'ZXhhbXBsZS1yZmMtOTQyMS1obWFjLXNlY3JldC0zMiE=' },
}

/**
 * An app that sends webhooks (from its own SQLite database) and receives them, with the API of the .NET example:
 * POST /endpoints, POST /orders/:id/paid, POST /dispatch, POST /hooks/{standard,rfc}, GET /received.
 */
export function createApp(file = ':memory:') {
  const db = new DatabaseSync(file)
  const script = readFileSync(new URL(import.meta.resolve('@leonardopottmayer/tars-webhooks-sql/sql/webhooks.sqlite.sql')), 'utf8')
  for (const statement of script.replace(/--.*$/gm, '').replaceAll('{schema}', 'main').split(';').map((s) => s.trim()).filter(Boolean)) db.exec(statement)
  const database = nodeSqliteDatabase(db)
  const { repository, publisher, deliveryStore } = sqlWebhooks(database)

  const algorithms = signatureAlgorithmCatalog()
  const protector = secretProtector({ keys: { v1: settings.protectionKey }, activeKeyVersion: 'v1' })
  const dispatcher = webhookDispatcher({
    store: deliveryStore,
    sender: httpWebhookSender({
      protector,
      standardSigner: standardWebhookSigner(algorithms),
      httpSignatureSigner: httpSignatureWebhookSigner(httpMessageSigner(algorithms)),
    }),
  })
  const rfcKey = { id: settings.rfcKey.id, algorithm: 'hmac-sha256', secret: Buffer.from(settings.rfcKey.secret, 'base64') }
  const receiver = webhookReceiver({
    sources: {
      standard: { keys: [settings.standardSecret] },
      rfc: { scheme: 'http-signatures', httpSignatureKeys: inMemoryKeyResolver([rfcKey]) },
    },
    duplicates: cacheDuplicateStore(memoryCache()),
    standardVerifier: standardWebhookVerifier({ algorithms }),
    httpSignatureVerifier: httpSignatureWebhookVerifier(httpMessageVerifier({ algorithms })),
  })

  const received: { source: string; id: string; body: string }[] = []
  const app = express()
  app.use(express.json({ verify: keepRawBody }))

  app.post('/endpoints', async (req, res) => {
    const { url, scheme, secret, eventTypes = [], keyId, algorithm } = req.body as {
      url: string; scheme: 'StandardWebhooks' | 'HttpSignatures'; secret: string; eventTypes?: string[]; keyId?: string; algorithm?: string
    }
    const id = crypto.randomUUID()
    const s: WebhookScheme = scheme === 'HttpSignatures' ? 'http-signatures' : 'standard-webhooks'
    await repository.addEndpoint({
      id, url, scheme: s, eventTypes, createdAt: new Date(), protectedSecret: protector.protect(secret, protectionContext(id)),
      ...(keyId && { keyId }), ...(algorithm && { algorithm }),
    })
    res.json({ id })
  })
  app.post('/orders/:id/paid', async (req, res) => {
    await database.unitOfWork.run(async () => {
      // ... the order's own change goes here, in the same transaction ...
      await publisher.publish({ id: crypto.randomUUID(), type: 'orders.order-paid', version: 1, occurredAt: new Date(), data: { orderId: req.params.id } })
    })
    res.status(202).end()
  })
  app.post('/dispatch', async (_req, res) => void res.json({ sent: await dispatcher.dispatchOnce() }))
  for (const source of ['standard', 'rfc'])
    app.post(`/hooks/${source}`, webhook(receiver, source), (req, res) => {
      received.push({ source, id: String(req.headers['webhook-id']), body: JSON.stringify(req.body) })
      res.status(204).end()
    })
  app.get('/received', (_req, res) => void res.json(received))
  app.use(tarsErrors())
  return { app, dispatcher }
}
