import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { contextFromHeaders, currentContext, runWithContext, setContextHooks } from '../src/index.js'
import { withTarsContext } from '../src/fetch.js'
import { tarsContext } from '../src/node.js'

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736'
const headers = (h: Record<string, string>) => (name: string) => h[name.toLowerCase()]

describe('contextFromHeaders', () => {
  it('takes the correlation id from the header', () => {
    expect(contextFromHeaders(headers({ 'x-correlation-id': 'abc', traceparent: `00-${TRACE}-00f067aa0ba902b7-01` }))).toEqual({
      correlationId: 'abc',
      traceId: TRACE,
    })
  })
  it('falls back to the trace id', () => {
    expect(contextFromHeaders(headers({ traceparent: `00-${TRACE}-00f067aa0ba902b7-01` })).correlationId).toBe(TRACE)
  })
  it('generates an id without either, and ignores an invalid traceparent', () => {
    const context = contextFromHeaders(headers({ traceparent: `00-${'0'.repeat(32)}-00f067aa0ba902b7-01` }))
    expect(context.traceId).toBeUndefined()
    expect(context.correlationId).toMatch(/^[0-9a-f-]{36}$/)
  })
})

it('node middleware runs the request in the context and echoes the id', async () => {
  const middleware = tarsContext()
  const server = createServer((req, res) =>
    middleware(req, res, async () => {
      await new Promise((r) => setTimeout(r, 1))
      res.end(currentContext()?.correlationId)
    }),
  )
  await new Promise<void>((r) => server.listen(0, r))
  try {
    const response = await fetch(`http://localhost:${(server.address() as AddressInfo).port}`, {
      headers: { 'X-Correlation-ID': 'from-client' },
    })
    expect(await response.text()).toBe('from-client')
    expect(response.headers.get('x-correlation-id')).toBe('from-client')
  } finally {
    server.close()
  }
})

it('fetch wrapper runs the handler in the context and echoes the id', async () => {
  const handler = withTarsContext(async () => Response.json({ id: currentContext()?.correlationId }))
  const response = await handler(new Request('http://x', { headers: { 'X-Correlation-ID': 'r1' } }))
  expect(await response.json()).toEqual({ id: 'r1' })
  expect(response.headers.get('X-Correlation-ID')).toBe('r1')
  expect(currentContext()).toBeUndefined()
})

it('uses the hooks: trace id without traceparent, and onStart before the handler', () => {
  const started: string[] = []
  setContextHooks({ traceId: () => 'b'.repeat(32), onStart: (c) => started.push(c.correlationId) })
  try {
    const context = contextFromHeaders(() => undefined)
    expect(context).toEqual({ correlationId: 'b'.repeat(32), traceId: 'b'.repeat(32) })
    expect(runWithContext(context, () => started.length)).toBe(1)
  } finally {
    setContextHooks({})
  }
})
