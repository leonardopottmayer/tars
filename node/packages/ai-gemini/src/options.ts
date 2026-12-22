/** The name both clients register under with `aiProviders`. */
export const GEMINI = 'gemini'

export interface GeminiOptions {
  /** Used when a request carries no `apiKey`; leave it out when every user brings their own. */
  apiKey?: string
  /** Default `https://generativelanguage.googleapis.com/`. */
  baseUrl?: string
  /** Until the response starts. Default 100 seconds. */
  requestTimeoutMs?: number
  /** Retries of a transient failure (429, 5xx, network), with exponential backoff and jitter, honouring `Retry-After`. Default 3; 0 turns them off. */
  maxRetries?: number
  /** The first backoff. Default 1 second. */
  retryBaseDelayMs?: number
}
