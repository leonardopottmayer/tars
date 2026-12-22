import {
  Metadata,
  type ServerDuplexStream,
  type ServerReadableStream,
  type ServerUnaryCall,
  type ServerWritableStream,
  type ServiceDefinition,
  type ServiceError,
  type UntypedServiceImplementation,
} from '@grpc/grpc-js'
import { unauthorized } from '@leonardopottmayer/tars-core'
import { contextFromHeaders, runWithContext } from '@leonardopottmayer/tars-context'
import { resolveTenant, runWithTenant, type TenantResolution } from '@leonardopottmayer/tars-multitenancy'
import { type Authenticator, runWithUser } from '@leonardopottmayer/tars-user-context'
import { toServiceError } from './errors.js'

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
