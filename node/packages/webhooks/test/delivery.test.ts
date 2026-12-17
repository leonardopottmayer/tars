import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import {
  DEFAULT_SCHEDULE_MS,
  headerFields,
  httpWebhookSender,
  jsonWebhookPayload,
  protectionContext,
  standardRetryPolicy,
  standardWebhookSigner,
  standardWebhookVerifier,
  type WebhookAttemptResult,
  type WebhookDelivery,
  type WebhookDeliveryResult,
  webhookDispatcher,
} from '../src/index.js'

const d = vectors<{
  delivery: {
    timeoutSeconds: number
    maxAttempts: number
    scheduleSeconds: number[]
    outcomes: { status: number | null; outcome: string }[]
    nextAttempt: { failedAttempt: number; retryAfter?: string; failedAt?: number; delaySeconds: number | null }[]
  }
}>('webhooks').delivery

const policy = standardRetryPolicy()

describe('delivery (spec/conformance/webhooks.json)', () => {
  it('uses the spec schedule', () => {
    expect(DEFAULT_SCHEDULE_MS).toHaveLength(d.maxAttempts)
    expect(DEFAULT_SCHEDULE_MS.map((ms) => ms / 1000)).toEqual(d.scheduleSeconds)
  })
  it.each(d.outcomes)('classifies $status as $outcome', (c) => expect(policy.classify(c.status ?? undefined)).toBe(c.outcome))
  it.each(d.nextAttempt)('schedules after attempt $failedAttempt (Retry-After $retryAfter)', (c) =>
    expect(policy.nextDelayMs(c.failedAttempt, c.retryAfter, new Date((c.failedAt ?? 0) * 1000))).toBe(
      c.delaySeconds === null ? undefined : c.delaySeconds * 1000,
    ),
  )
})

it('writes the payload of the spec', () => {
  const body = jsonWebhookPayload({ id: 'e', type: 'orders.order-paid', version: 1, occurredAt: new Date('2026-12-17T13:05:00Z'), data: { orderId: '42' } })
  expect(new TextDecoder().decode(body)).toBe('{"type":"orders.order-paid","version":1,"timestamp":"2026-12-17T13:05:00Z","data":{"orderId":"42"}}')
})

const T0 = Date.parse('2026-12-17T13:00:00Z')
const delivery = (over: Partial<WebhookDelivery['endpoint']> = {}, attempts = 0): WebhookDelivery => ({
  messageId: 'm1',
  webhookId: 'w1',
  body: new Uint8Array([123, 125]),
  attempts,
  endpoint: { id: 'ep1', url: 'https://x/', scheme: 'standard-webhooks', protectedSecret: 's', disabled: false, ...over },
})

/** Runs one pass over `leased` with a sender that answers `answer`, and returns what was recorded. */
async function dispatch(leased: WebhookDelivery, answer: WebhookAttemptResult | (() => never)) {
  const recorded: WebhookDeliveryResult[] = []
  const errors: unknown[] = []
  const dispatcher = webhookDispatcher({
    store: { lease: async () => [leased], record: async (r) => void recorded.push(...r), purge: async () => 0 },
    sender: async () => (typeof answer === 'function' ? answer() : answer),
    now: () => T0,
    random: () => 1,
    onError: (e) => errors.push(e),
  })
  expect(await dispatcher.dispatchOnce()).toBe(1)
  return { result: recorded[0]!, errors }
}

describe('webhookDispatcher', () => {
  it('records a delivered message', async () => {
    const { result } = await dispatch(delivery(), { status: 204 })
    expect(result).toMatchObject({ messageId: 'm1', endpointId: 'ep1', delivered: true, disableEndpoint: false, status: 204 })
    expect(result.nextAttemptAt).toBeUndefined()
  })

  it('retries a failure on the schedule, with at most 10% jitter', async () => {
    const { result } = await dispatch(delivery({}, 1), { status: 500, error: 'boom' })
    expect(result).toMatchObject({ delivered: false, disableEndpoint: false, status: 500, error: 'boom' })
    expect(result.nextAttemptAt!.getTime()).toBe(T0 + 300_000 * 1.1)
  })

  it('honors Retry-After when it asks for more', async () => {
    const { result } = await dispatch(delivery(), { status: 429, retryAfter: '600' })
    expect(result.nextAttemptAt!.getTime()).toBe(T0 + 600_000 * 1.1)
  })

  it('fails for good after the last attempt', async () => {
    const { result } = await dispatch(delivery({}, 9), { status: 500 })
    expect(result.nextAttemptAt).toBeUndefined()
    expect(result.delivered).toBe(false)
  })

  it('disables the endpoint on 410', async () => {
    const { result } = await dispatch(delivery(), { status: 410 })
    expect(result).toMatchObject({ disableEndpoint: true })
    expect(result.nextAttemptAt).toBeUndefined()
  })

  it('disables an endpoint failing for five days', async () => {
    expect((await dispatch(delivery({ failingSince: new Date(T0 - 5 * 86_400_000) }), { status: 500 })).result.disableEndpoint).toBe(true)
    expect((await dispatch(delivery({ failingSince: new Date(T0 - 5 * 86_400_000 + 1) }), { status: 500 })).result.disableEndpoint).toBe(false)
  })

  it('fails a message to a disabled endpoint unsent', async () => {
    const { result } = await dispatch(delivery({ disabled: true }), () => {
      throw new Error('sent')
    })
    expect(result).toMatchObject({ delivered: false, disableEndpoint: false, error: 'The endpoint is disabled.' })
    expect(result.nextAttemptAt).toBeUndefined()
  })

  it('retries when the sender throws', async () => {
    const { result, errors } = await dispatch(delivery(), () => {
      throw new Error('no secret')
    })
    expect(result).toMatchObject({ delivered: false, error: 'no secret' })
    expect(result.nextAttemptAt!.getTime()).toBe(T0 + 5_000 * 1.1)
    expect(errors).toHaveLength(1)
  })
})

describe('webhook purge', () => {
  const store = (calls: [Date, number][], answers: number[]) => ({
    lease: async () => [],
    record: async () => {},
    purge: async (before: Date, size: number) => (calls.push([before, size]), answers.shift() ?? 0),
  })

  it('deletes what was delivered before the retention, and nothing when kept for good', async () => {
    const calls: [Date, number][] = []
    expect(await webhookDispatcher({ store: store(calls, [3]), sender: async () => ({}), now: () => T0 }).purgeOnce()).toBe(3)
    expect(calls).toEqual([[new Date(T0 - 7 * 86_400_000), 500]])
    expect(await webhookDispatcher({ store: store(calls, [3]), sender: async () => ({}), retentionMs: 0 }).purgeOnce()).toBe(0)
    expect(calls).toHaveLength(1)
  })

  it('purges a backlog in batches while polling, once per interval', async () => {
    const calls: [Date, number][] = []
    let t = T0
    const dispatcher = webhookDispatcher({ store: store(calls, [2, 2, 1]), sender: async () => ({}), now: () => t, purgeBatchSize: 2, pollingIntervalMs: 1 })
    dispatcher.start()
    await new Promise((r) => setTimeout(r, 20))
    expect(calls, 'not before the first interval').toHaveLength(0)
    t += 3_600_000
    await new Promise((r) => setTimeout(r, 20))
    await dispatcher.stop()
    expect(calls).toHaveLength(3)
  })
})

describe('httpWebhookSender', () => {
  const secret = 'whsec_MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3'
  // Marks a value with its context and refuses another, as the real protector does.
  const protector = {
    protect: (plaintext: string, context = '') => `${context}|${plaintext}`,
    unprotect: (value: string, context = '') => {
      if (!value.startsWith(`${context}|`)) throw new Error('wrong context')
      return value.slice(context.length + 1)
    },
  }

  async function receiver(answer: (req: IncomingMessage, body: Buffer) => [number, Record<string, string>?]) {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const [status, headers] = answer(req, Buffer.concat(chunks))
        res.writeHead(status, headers).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, resolve))
    return { url: `http://localhost:${(server.address() as AddressInfo).port}/hooks`, close: () => server.close() }
  }

  const sender = (timeoutMs?: number) => httpWebhookSender({ protector, standardSigner: standardWebhookSigner(), ...(timeoutMs && { timeoutMs }) })

  it('sends a signed request a Standard Webhooks receiver accepts', async () => {
    let verified = false
    const r = await receiver((req, body) => {
      standardWebhookVerifier().verify({ method: 'POST', url: r.url, headers: headerFields(req.rawHeaders), body }, { keys: [secret], endpointId: 'ep1' })
      verified = req.headers['content-type'] === 'application/json' && body.toString() === '{}'
      return [204]
    })
    try {
      const result = await sender()(delivery({ url: r.url, protectedSecret: protector.protect(secret, protectionContext('ep1')) }))
      expect(result).toEqual({ status: 204 })
      expect(verified).toBe(true)
    } finally {
      r.close()
    }
  })

  it('reports Retry-After and failures without throwing', async () => {
    const r = await receiver(() => [503, { 'retry-after': '120' }])
    try {
      const protectedSecret = protector.protect(secret, protectionContext('ep1'))
      expect(await sender()(delivery({ url: r.url, protectedSecret }))).toEqual({ status: 503, retryAfter: '120', error: 'The endpoint answered 503.' })
      expect((await sender()(delivery({ url: 'http://localhost:1/closed', protectedSecret }))).status).toBeUndefined()
    } finally {
      r.close()
    }
  })

  it('does not follow redirects', async () => {
    const r = await receiver(() => [302, { location: 'https://example.com/' }])
    try {
      expect((await sender()(delivery({ url: r.url, protectedSecret: protector.protect(secret, protectionContext('ep1')) }))).status).toBe(302)
    } finally {
      r.close()
    }
  })
})
