import { type ChildProcess, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp, settings } from '../src/app.js'

/**
 * Tars for Rust and Tars for Node sending to each other with Standard Webhooks (Rust has no RFC 9421 yet): the Rust
 * example (rust/examples/webhooks) runs from its build, named by TARS_RUST_WEBHOOKS_EXAMPLE (the path to its binary).
 * Without it, the test is skipped.
 */
const binary = process.env.TARS_RUST_WEBHOOKS_EXAMPLE
let rust: ChildProcess | undefined
let rustBase = ''
let nodeBase = ''
let close = () => {}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => resolve(port))
    })
  })
const post = (base: string, path: string, body?: unknown) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })
const received = async (base: string) => (await (await fetch(`${base}/received`)).json()) as { source: string; id: string; body: string }[]
const register = async (from: string, to: string) =>
  expect((await post(from, '/endpoints', { url: `${to}/hooks/standard`, scheme: 'StandardWebhooks', secret: settings.standardSecret })).ok).toBe(true)

beforeAll(async () => {
  if (!binary) return
  const port = await freePort()
  rustBase = `http://127.0.0.1:${port}`
  rust = spawn(binary, [], { stdio: 'inherit', env: { ...process.env, TARS_LISTEN: `127.0.0.1:${port}` } })
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${rustBase}/received`)).ok) break
    } catch {
      if (i > 60) throw new Error('The Rust example did not start.')
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  const { app } = createApp()
  const server = app.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  nodeBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => server.close()
}, 30_000)

afterAll(() => {
  close()
  rust?.kill()
})

it.skipIf(!binary)('interop: Rust sends to Node', async () => {
  await register(rustBase, nodeBase)
  expect((await post(rustBase, '/orders/17/paid')).status).toBe(202)
  expect(await (await post(rustBase, '/dispatch')).json()).toEqual({ sent: 1 })
  const got = (await received(nodeBase)).filter((r) => JSON.parse(r.body).data.orderId === '17')
  expect(got.map((r) => r.source)).toEqual(['standard'])
  expect(JSON.parse(got[0]!.body)).toMatchObject({ type: 'orders.order-paid', version: 1 })
})

it.skipIf(!binary)('interop: Node sends to Rust', async () => {
  await register(nodeBase, rustBase)
  expect((await post(nodeBase, '/orders/18/paid')).status).toBe(202)
  expect(await (await post(nodeBase, '/dispatch')).json()).toEqual({ sent: 1 })
  const got = (await received(rustBase)).filter((r) => JSON.parse(r.body).data.orderId === '18')
  expect(got.map((r) => r.source)).toEqual(['standard'])
})
