import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { createApp, settings } from '../src/app.js'

it('webhooks: sends an order webhook to itself with both schemes, once', async () => {
  const { app } = createApp()
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const post = (path: string, body?: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  try {
    await post('/endpoints', { url: `${base}/hooks/standard`, scheme: 'StandardWebhooks', secret: settings.standardSecret })
    await post('/endpoints', { url: `${base}/hooks/rfc`, scheme: 'HttpSignatures', secret: settings.rfcKey.secret, keyId: settings.rfcKey.id, algorithm: 'hmac-sha256' })
    expect((await post('/orders/42/paid')).status).toBe(202)
    expect(await (await post('/dispatch')).json()).toEqual({ sent: 2 })

    const received = (await (await fetch(`${base}/received`)).json()) as { source: string; id: string; body: string }[]
    expect(received.map((r) => r.source).sort()).toEqual(['rfc', 'standard'])
    expect(new Set(received.map((r) => r.id)).size, 'both get the event id as webhook-id').toBe(1)
    for (const r of received) expect(JSON.parse(r.body)).toMatchObject({ type: 'orders.order-paid', data: { orderId: '42' } })
    expect(await (await post('/dispatch')).json(), 'both were delivered').toEqual({ sent: 0 })
    expect((await post('/hooks/standard', {})).status, 'unsigned').toBe(401)
  } finally {
    server.close()
  }
})
