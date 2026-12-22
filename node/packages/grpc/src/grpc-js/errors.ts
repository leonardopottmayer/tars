import { Metadata, type ServiceError } from '@grpc/grpc-js'
import { problemFor, problemForStatus, TarsError } from '@leonardopottmayer/tars-core'
import { InvalidTokenError } from '@leonardopottmayer/tars-user-context'
import { fromGrpcStatus, STATUS_DETAILS_KEY, toGrpcStatus } from '../index.js'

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
