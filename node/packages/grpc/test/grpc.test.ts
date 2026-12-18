import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { credentials, loadPackageDefinition, Metadata, Server, ServerCredentials, type ServiceError, status } from '@grpc/grpc-js'
import { loadSync } from '@grpc/proto-loader'
import { forbidden, type HttpProblem, notFound, TarsError, TarsErrorCodes, validationError } from '@leonardopottmayer/tars-core'
import { currentContext, runWithContext } from '@leonardopottmayer/tars-context'
import { claimSource, currentTenant, headerSource, runWithTenant } from '@leonardopottmayer/tars-multitenancy'
import { bearer, currentUser } from '@leonardopottmayer/tars-user-context'
import { vectors } from '../../../test-support/conformance.js'
import { AUDIENCE, startIssuer } from '../../../test-support/issuer.js'
import { fromGrpcStatus, toGrpcStatus } from '../src/index.js'
import { tarsClientInterceptor, tarsErrorOf, tarsService } from '../src/grpc-js.js'

const v = vectors<{
  toStatus: { reason: string; problem: Omit<HttpProblem, 'type'>; grpcCode: number; message: string; details: string }[]
  fromStatus: { reason: string; grpcCode: number; message: string; details: string | null; error: { code: string; type: string; detail: string; errors?: unknown } }[]
}>('grpc')

describe('conformance', () => {
  it('writes the status of a problem', () => {
    for (const c of v.toStatus) {
      const s = toGrpcStatus({ type: 'about:blank', ...c.problem })
      expect({ code: s.code, message: s.message, details: Buffer.from(s.details).toString('base64') }, c.reason).toEqual({ code: c.grpcCode, message: c.message, details: c.details })
    }
  })

  it('reads the Tars error of a status', () => {
    for (const c of v.fromStatus) {
      const e = fromGrpcStatus(c.grpcCode, c.message, c.details ? Buffer.from(c.details, 'base64') : null)
      expect({ code: e.code, type: e.type, detail: e.detail, ...(e.errors ? { errors: e.errors } : {}) }, c.reason).toEqual(c.error)
    }
  })
})

// A real grpc-js server and client, with the test issuer's tokens.
const definition = loadPackageDefinition(loadSync(join(import.meta.dirname, 'orders.proto'), { keepCase: false })) as any
let issuer: Awaited<ReturnType<typeof startIssuer>>
let server: Server
let client: any

const call = <T>(method: string, request: object, metadata: Record<string, string> = {}) =>
  new Promise<T>((resolve, reject) => {
    const m = new Metadata()
    for (const [k, value] of Object.entries(metadata)) m.set(k, value)
    client[method](request, m, (error: ServiceError | null, response: T) => (error ? reject(error) : resolve(response)))
  })

beforeAll(async () => {
  issuer = await startIssuer()
  server = new Server()
  server.addService(
    definition.orders.Orders.service,
    tarsService(
      definition.orders.Orders.service,
      {
        Get: (request: any) => {
          if (request.id === 'missing') throw notFound('Orders.NotFound', 'Order missing was not found.')
          if (request.id === '') throw validationError([{ pointer: '#/id', detail: 'Id is required.', code: 'Orders.IdRequired' }], 'Orders.InvalidRequest')
          if (request.id === 'boom') throw new Error('secret database detail')
          return { id: request.id }
        },
        Whoami: () => ({ user: currentUser()?.id ?? '', tenant: currentTenant()?.key ?? '', correlationId: currentContext()?.correlationId ?? '' }),
        Watch: async function* (request: any) {
          yield { id: `${request.id}-1` }
          throw notFound('Orders.NotFound', 'Gone.')
        },
      },
      {
        authenticate: bearer({ issuer: issuer.issuer, audience: AUDIENCE }),
        tenants: { sources: [headerSource(), claimSource()] },
        permissions: { Whoami: 'orders.read' },
        authorization: {
          authorize: async () => {
            if (currentUser()?.id === 'nobody') throw forbidden(TarsErrorCodes.PermissionDenied)
          },
        },
      },
    ),
  )
  const port = await new Promise<number>((resolve, reject) => server.bindAsync('127.0.0.1:0', ServerCredentials.createInsecure(), (e, p) => (e ? reject(e) : resolve(p))))
  client = new definition.orders.Orders(`127.0.0.1:${port}`, credentials.createInsecure(), { interceptors: [tarsClientInterceptor] })
})

afterAll(() => {
  client?.close()
  server?.forceShutdown()
  issuer?.close()
})

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (e: ServiceError) => e,
  )
  expect(error).toBeDefined()
  return { code: error!.code, tars: tarsErrorOf(error!) }
}

describe('grpc-js', () => {
  it('answers a call', async () => {
    expect(await call('Get', { id: '42' })).toEqual({ id: '42' })
  })

  it('answers a Tars error with its status and details', async () => {
    const missing = await failure(call('Get', { id: 'missing' }))
    expect(missing.code).toBe(status.NOT_FOUND)
    expect(missing.tars).toMatchObject({ type: 'not-found', code: 'Orders.NotFound', detail: 'Order missing was not found.' })

    const invalid = await failure(call('Get', { id: '' }))
    expect(invalid.code).toBe(status.INVALID_ARGUMENT)
    expect(invalid.tars.errors).toEqual([{ pointer: '#/id', detail: 'Id is required.', code: 'Orders.IdRequired' }])
  })

  it('reveals nothing of an unexpected error', async () => {
    const boom = await failure(call('Get', { id: 'boom' }))
    expect(boom.code).toBe(status.INTERNAL)
    expect(boom.tars).toMatchObject({ type: 'unexpected', code: 'Tars.InternalServerError', detail: 'An unexpected error occurred.' })
  })

  it('runs a call with its user, tenant and correlation id, and the client sends the current ones', async () => {
    const token = await issuer.sign({ sub: 'u1' })
    const who = await runWithContext({ correlationId: 'corr-1' }, () => runWithTenant('acme', () => call('Whoami', {}, { authorization: `Bearer ${token}` })))
    expect(who).toEqual({ user: 'u1', tenant: 'acme', correlationId: 'corr-1' })
  })

  it('checks permissions', async () => {
    expect((await failure(call('Whoami', {}))).tars).toMatchObject({ type: 'unauthorized', code: 'Tars.Unauthorized' })
    const denied = await failure(call('Whoami', {}, { authorization: `Bearer ${await issuer.sign({ sub: 'nobody' })}` }))
    expect(denied.code).toBe(status.PERMISSION_DENIED)
    expect(denied.tars.code).toBe('Tars.PermissionDenied')
    const refused = await failure(call('Whoami', {}, { authorization: 'Bearer not-a-token' }))
    expect(refused.code).toBe(status.UNAUTHENTICATED)
  })

  it('refuses tenant sources that disagree', async () => {
    const token = await issuer.sign({ sub: 'u1', tenant_key: 'acme' })
    const mismatch = await failure(call('Whoami', {}, { authorization: `Bearer ${token}`, 'x-tenant-key': 'globex' }))
    expect(mismatch.code).toBe(status.PERMISSION_DENIED)
    expect(mismatch.tars.code).toBe('Tars.TenantMismatch')
  })

  it('streams responses and ends a stream with the status of what it throws', async () => {
    const stream = client.Watch({ id: 'o' })
    const received: unknown[] = []
    const error = await new Promise<ServiceError>((resolve) => {
      stream.on('data', (d: unknown) => received.push(d))
      stream.on('error', resolve)
    })
    expect(received).toEqual([{ id: 'o-1' }])
    expect(error.code).toBe(status.NOT_FOUND)
    expect(tarsErrorOf(error)).toBeInstanceOf(TarsError)
    expect(tarsErrorOf(error).code).toBe('Orders.NotFound')
  })
})
