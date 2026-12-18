import {
  InterceptingCall,
  type Interceptor,
  Metadata,
  type ServerDuplexStream,
  type ServerReadableStream,
  type ServerUnaryCall,
  type ServerWritableStream,
  type ServiceDefinition,
  type ServiceError,
  type UntypedServiceImplementation,
} from '@grpc/grpc-js'
import { problemFor, problemForStatus, TarsError, unauthorized } from '@leonardopottmayer/tars-core'
import { CORRELATION_HEADER, contextFromHeaders, currentContext, runWithContext } from '@leonardopottmayer/tars-context'
import { currentTenant, resolveTenant, runWithTenant, type TenantResolution } from '@leonardopottmayer/tars-multitenancy'
import { type Authenticator, InvalidTokenError, runWithUser } from '@leonardopottmayer/tars-user-context'
import { fromGrpcStatus, STATUS_DETAILS_KEY, toGrpcStatus } from './index.js'

type AnyCall = ServerUnaryCall<unknown, unknown> | ServerReadableStream<unknown, unknown> | ServerWritableStream<unknown, unknown> | ServerDuplexStream<unknown, unknown>

/**
 * A method of a service: unary and client-streaming methods return the response; server-streaming and bidirectional ones
 * return (or are) an async iterable of responses. A client-streaming or bidirectional method reads the requests from
 * `call`, an async iterable.
 */
export type TarsMethod = (request: unknown, call: AnyCall) => unknown

export interface TarsServiceOptions {
  /** Who calls: tars-user-context's `bearer(...)`, from the `authorization` metadata. */
  authenticate?: Authenticator
  /** The tenant of a call, from `x-tenant-key` and the token, as tars-multitenancy resolves a request's. */
  tenants?: TenantResolution
  /** The permissions each method requires, by method name (`GetOrder`), checked by `authorization`. */
  permissions?: Record<string, string | readonly string[]>
  /** tars-authorization's `authorization(...)`, or anything with its `authorize`. */
  authorization?: { authorize(permissions: string | readonly string[]): Promise<void> }
}

/** The `ServiceError` a server answers for anything thrown (spec/grpc.md, "Errors"). */
export function toServiceError(error: unknown): Partial<ServiceError> {
  if (!(error instanceof TarsError) && !(error instanceof InvalidTokenError)) console.error('A gRPC call failed', error)
  const status = toGrpcStatus(error instanceof InvalidTokenError ? problemForStatus(401) : problemFor(error))
  const metadata = new Metadata()
  metadata.set(STATUS_DETAILS_KEY, Buffer.from(status.details))
  return { code: status.code, details: status.message, metadata }
}

/** The Tars error of a failed call, as a client reads it (spec/grpc.md, "Reading a failure"). */
export function tarsErrorOf(error: ServiceError): TarsError {
  const details = error.metadata?.get(STATUS_DETAILS_KEY)[0]
  return fromGrpcStatus(error.code, error.details, typeof details === 'string' ? undefined : details)
}

const header = (metadata: Metadata) => (name: string) => {
  const value = metadata.get(name.toLowerCase())[0]
  return typeof value === 'string' ? value : undefined
}

/**
 * Wraps a service's methods (`server.addService(definition, tarsService(definition, methods, options))`): each call runs
 * with the user, tenant and correlation id of its metadata as the current ones, checks the method's permissions, and
 * answers anything thrown with the Tars status and details.
 */
export function tarsService(definition: ServiceDefinition, methods: Record<string, TarsMethod>, options: TarsServiceOptions = {}): UntypedServiceImplementation {
  const { authenticate, tenants, permissions = {}, authorization } = options
  for (const name of Object.keys(permissions))
    if (!(name in definition)) throw new Error(`The service has no method '${name}' to require permissions for.`)
  if (Object.keys(permissions).length && !authorization) throw new Error('Permissions need `authorization` to check them.')

  const run = async (name: string, call: AnyCall, fn: () => Promise<unknown>): Promise<unknown> => {
    const read = header(call.metadata)
    return runWithContext(contextFromHeaders(read), async () => {
      const user = await authenticate?.(read)
      return runWithUser(user, async () => {
        const tenant = tenants ? await resolveTenant(tenants, { header: read, host: read(':authority') }) : undefined
        return runWithTenant(tenant, async () => {
          const required = permissions[name]
          if (required) {
            if (!user) throw unauthorized()
            await authorization!.authorize(required)
          }
          return fn()
        })
      })
    })
  }

  const implementation: UntypedServiceImplementation = {}
  for (const [name, method] of Object.entries(definition)) {
    const handler = methods[name] ?? methods[method.originalName ?? '']
    if (!handler) throw new Error(`The service's method '${name}' has no implementation.`)
    if (!method.responseStream)
      implementation[name] = (call: ServerUnaryCall<unknown, unknown> | ServerReadableStream<unknown, unknown>, callback: (error: Partial<ServiceError> | null, value?: unknown) => void) =>
        void run(name, call, async () => handler(method.requestStream ? call : (call as ServerUnaryCall<unknown, unknown>).request, call)).then(
          (response) => callback(null, response),
          (error: unknown) => callback(toServiceError(error)),
        )
    else
      implementation[name] = (call: ServerWritableStream<unknown, unknown> | ServerDuplexStream<unknown, unknown>) =>
        void run(name, call, async () => {
          for await (const response of (await handler(method.requestStream ? call : (call as ServerWritableStream<unknown, unknown>).request, call)) as AsyncIterable<unknown>) {
            if (call.cancelled) return
            if (!call.write(response)) await new Promise((r) => call.once('drain', r))
          }
        }).then(
          () => call.end(),
          (error: unknown) => call.cancelled || call.emit('error', toServiceError(error)),
        )
  }
  return implementation
}

/**
 * A client interceptor (`new Client(address, credentials, { interceptors: [tarsClientInterceptor] })`) that sends the
 * current correlation id and tenant on every call. A token goes in the channel's call credentials.
 */
export const tarsClientInterceptor: Interceptor = (options, nextCall): InterceptingCall =>
  new InterceptingCall(nextCall(options), {
    start(metadata, listener, next) {
      const correlationId = currentContext()?.correlationId
      if (correlationId) metadata.set(CORRELATION_HEADER.toLowerCase(), correlationId)
      const tenant = currentTenant()
      if (tenant) metadata.set('x-tenant-key', tenant.key)
      next(metadata, listener)
    },
  })
