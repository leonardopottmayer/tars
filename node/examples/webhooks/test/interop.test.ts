import { type ChildProcess, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp, settings } from '../src/app.js'

/**
 * Tars for .NET and Tars for Node sending to each other, both schemes each way: the .NET example
 * (dotnet/examples/Pottmayer.Tars.Examples.Webhooks) runs from its build, named by TARS_DOTNET_WEBHOOKS_EXAMPLE
 * (the path to its .dll). Without it, the test is skipped.
 */
const dll = process.env.TARS_DOTNET_WEBHOOKS_EXAMPLE
let dotnet: ChildProcess | undefined
let dotnetBase = ''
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
const register = (from: string, to: string) =>
  Promise.all([
    post(from, '/endpoints', { url: `${to}/hooks/standard`, scheme: 'StandardWebhooks', secret: settings.standardSecret }),
    post(from, '/endpoints', { url: `${to}/hooks/rfc`, scheme: 'HttpSignatures', secret: settings.rfcKey.secret, keyId: settings.rfcKey.id, algorithm: 'hmac-sha256' }),
  ]).then((rs) => rs.forEach((r) => expect(r.ok, `register on ${from}`).toBe(true)))

beforeAll(async () => {
  if (!dll) return
  const port = await freePort()
  dotnetBase = `http://127.0.0.1:${port}`
  dotnet = spawn('dotnet', [dll], {
    cwd: dirname(dll),
    stdio: 'inherit',
    env: {
      ...process.env,
      ASPNETCORE_URLS: dotnetBase,
      Tars__Data__Connections__default__ConnectionString: `Data Source=${join(tmpdir(), `tars-interop-${crypto.randomUUID()}.db`)}`,
      Tars__Web__Http__Webhooks__PollingInterval: '01:00:00', // the test dispatches by hand
    },
  })
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${dotnetBase}/received`)).ok) break
    } catch {
      if (i > 120) throw new Error('The .NET example did not start.')
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  const { app } = createApp()
  const server = app.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  nodeBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => server.close()
}, 90_000)

afterAll(() => {
  close()
  dotnet?.kill()
})

it.skipIf(!dll)('interop: .NET sends to Node, both schemes', async () => {
  await register(dotnetBase, nodeBase)
  expect((await post(dotnetBase, '/orders/7/paid')).status).toBe(202)
  expect(await (await post(dotnetBase, '/dispatch')).json()).toEqual({ sent: 2 })
  const got = (await received(nodeBase)).filter((r) => JSON.parse(r.body).data.orderId === '7')
  expect(got.map((r) => r.source).sort()).toEqual(['rfc', 'standard'])
  for (const r of got) expect(JSON.parse(r.body)).toMatchObject({ type: 'orders.order-paid', version: 1 })
})

it.skipIf(!dll)('interop: Node sends to .NET, both schemes', async () => {
  await register(nodeBase, dotnetBase)
  expect((await post(nodeBase, '/orders/8/paid')).status).toBe(202)
  expect(await (await post(nodeBase, '/dispatch')).json()).toEqual({ sent: 2 })
  const got = (await received(dotnetBase)).filter((r) => JSON.parse(r.body).data.orderId === '8')
  expect(got.map((r) => r.source).sort()).toEqual(['rfc', 'standard'])
})
