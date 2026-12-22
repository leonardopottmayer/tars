/**
 * An AI provider call failed. `permanent` is what callers act on: a permanent failure (unknown model, malformed
 * request, missing or invalid key) fails the same way on a retry; a transient one (unreachable, overloaded) may not.
 */
export class AiError extends Error {
  readonly provider: string
  readonly permanent: boolean
  /** The model the request named, when known. */
  readonly model: string | undefined
  /** The HTTP status behind the failure, when the server answered. */
  readonly status: number | undefined

  constructor(provider: string, message: string, init: { permanent: boolean; model?: string; status?: number; cause?: unknown }) {
    super(message, { cause: init.cause })
    this.name = 'AiError'
    this.provider = provider
    this.permanent = init.permanent
    this.model = init.model
    this.status = init.status
  }
}
