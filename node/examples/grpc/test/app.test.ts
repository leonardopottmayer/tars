import { afterAll, beforeAll, expect, it } from 'vitest'
import { Metadata, type ServiceError, status } from '@grpc/grpc-js'
import { tarsErrorOf } from '@leonardopottmayer/tars-grpc/grpc-js'
import { ordersClient, startOrders } from '../src/app.js'

// Two instances: the relay's upstream is the server, so the Relay methods go from one to the other.
let server: Awaited<ReturnType<typeof startOrders>>
let relay: Awaited<ReturnType<typeof startOrders>>
const clients: any[] = []

beforeAll(async () => {
  server = await startOrders()
  relay = await startOrders({ upstream: server.address })
})

afterAll(() => {
  for (const c of clients) c.close()
  relay?.close()
  server?.close()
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

it('answers Tars errors with their gRPC status and code', async () => {
  expect(await call(server.address, 'Get', { id: '42' })).toEqual({ id: '42', servedBy: 'node' })
  expect(await failure(call(server.address, 'Get', { id: 'missing' }))).toMatchObject({ code: status.NOT_FOUND, tars: { code: 'Orders.NotFound' } })
  const invalid = await failure(call(server.address, 'Get', { id: '' }))
  expect(invalid.code).toBe(status.INVALID_ARGUMENT)
  expect(invalid.tars.errors).toEqual([{ pointer: '#/id', detail: 'Id is required.' }])
  const boom = await failure(call(server.address, 'Get', { id: 'boom' }))
  expect(boom).toMatchObject({ code: status.INTERNAL, tars: { code: 'Tars.InternalServerError' } })
  expect(boom.tars.detail).not.toContain('secret')
})

it('relays a call with its correlation id and tenant, and brings back the error', async () => {
  const context = { 'x-correlation-id': 'corr-1', 'x-tenant-key': 'acme' }
  expect(await call(relay.address, 'RelayWhoami', {}, context)).toEqual({ correlationId: 'corr-1', tenant: 'acme', servedBy: 'node' })
  expect(await failure(call(relay.address, 'RelayGet', { id: 'missing' }))).toMatchObject({ code: status.NOT_FOUND, tars: { code: 'Orders.NotFound' } })
  expect((await failure(call(server.address, 'RelayGet', { id: '1' }))).tars.code).toBe('Orders.NoUpstream')
})
