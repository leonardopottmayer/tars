import { InterceptingCall, type Interceptor } from '@grpc/grpc-js'
import { CORRELATION_HEADER, currentContext } from '@leonardopottmayer/tars-context'
import { currentTenant } from '@leonardopottmayer/tars-multitenancy'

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
