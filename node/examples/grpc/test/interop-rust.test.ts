import { type ChildProcess, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Metadata, type ServiceError, status } from '@grpc/grpc-js'
import { tarsErrorOf } from '@leonardopottmayer/tars-grpc/grpc-js'
import { ordersClient, startOrders } from '../src/app.js'

/**
 * Tars for Rust and Tars for Node calling each other over gRPC: the Rust example (rust/examples/grpc) runs from its
 * build, named by TARS_RUST_GRPC_EXAMPLE (the path to its binary), with this Node server as its upstream; a second Node
 * server has the Rust one as its upstream. Without the variable, the test is skipped.
 */
const binary = process.env.TARS_RUST_GRPC_EXAMPLE
let rust: ChildProcess | undefined
let rustAddress = ''
let node: Awaited<ReturnType<typeof startOrders>> | undefined
let nodeRelay: Awaited<ReturnType<typeof startOrders>> | undefined
const clients: any[] = []

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => resolve(port))
    })
  })

const call = <T>(address: string, method: string, request: object, metadata: Record<string, string> = {}) =>
  new Promise<T>((resolve, reject) => {
    const client = ordersClient(address)
    clients.push(client)
    const m = new Metadata()
    for (const [k, v] of Object.entries(metadata)) m.set(k, v)
    client[method](request, m, (error: ServiceError | null, response: T) => (error ? reject(error) : resolve(response)))
  })

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail('the call succeeded'),
    (e: ServiceError) => ({ code: e.code, tars: tarsErrorOf(e) }),
  )

const context = { 'x-correlation-id': 'corr-1', 'x-tenant-key': 'acme' }

beforeAll(async () => {
  if (!binary) return
  node = await startOrders()
  rustAddress = `127.0.0.1:${await freePort()}`
  rust = spawn(binary, [], { stdio: 'inherit', env: { ...process.env, TARS_LISTEN: rustAddress, UPSTREAM: `http://${node.address}` } })
  for (let i = 0; ; i++) {
    try {
      await call(rustAddress, 'Get', { id: 'ready' })
      break
    } catch {
      if (i > 60) throw new Error('The Rust example did not start.')
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  nodeRelay = await startOrders({ upstream: rustAddress })
}, 30_000)

afterAll(() => {
  for (const c of clients) c.close()
  nodeRelay?.close()
  node?.close()
  rust?.kill()
})

it.skipIf(!binary)('interop: Node reads the Rust server failures', async () => {
  expect(await call(rustAddress, 'Get', { id: '42' })).toEqual({ id: '42', servedBy: 'rust' })
  expect(await failure(call(rustAddress, 'Get', { id: 'missing' }))).toMatchObject({ code: status.NOT_FOUND, tars: { type: 'not-found', code: 'Orders.NotFound' } })
  const invalid = await failure(call(rustAddress, 'Get', { id: '' }))
  expect(invalid).toMatchObject({ code: status.INVALID_ARGUMENT, tars: { type: 'validation', code: 'Orders.InvalidRequest' } })
  expect(invalid.tars.errors).toMatchObject([{ pointer: '#/id', detail: 'Id is required.' }])
  expect(await failure(call(rustAddress, 'Get', { id: 'boom' }))).toMatchObject({ code: status.INTERNAL, tars: { code: 'Tars.InternalServerError' } })
})

it.skipIf(!binary)('interop: Rust calls Node with the correlation id and the tenant, and reads its failures', async () => {
  expect(await call(rustAddress, 'RelayWhoami', {}, context)).toEqual({ correlationId: 'corr-1', tenant: 'acme', servedBy: 'node' })
  expect(await failure(call(rustAddress, 'RelayGet', { id: 'missing' }))).toMatchObject({ code: status.NOT_FOUND, tars: { code: 'Orders.NotFound' } })
})

it.skipIf(!binary)('interop: Node calls Rust with the correlation id and the tenant, and reads its failures', async () => {
  expect(await call(nodeRelay!.address, 'RelayWhoami', {}, context)).toEqual({ correlationId: 'corr-1', tenant: 'acme', servedBy: 'rust' })
  expect(await failure(call(nodeRelay!.address, 'RelayGet', { id: 'missing' }))).toMatchObject({ code: status.NOT_FOUND, tars: { code: 'Orders.NotFound' } })
})
