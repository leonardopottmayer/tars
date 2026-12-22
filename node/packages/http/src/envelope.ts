import { type HttpOptions, traceIdIf } from './options.js'

/** The optional success envelope, the same as the .NET packages: `{ success, data, traceId }`. Errors are never wrapped. */
export interface Envelope<T = unknown> {
  success: true
  data: T
  traceId?: string
}

export const envelope = <T>(data: T, options: HttpOptions = {}): Envelope<T> => {
  const traceId = traceIdIf(options)
  return traceId ? { success: true, data, traceId } : { success: true, data }
}
