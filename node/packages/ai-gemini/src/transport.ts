import { AiError } from '@leonardopottmayer/tars-ai'
import { GEMINI, type GeminiOptions } from './options.js'

/** Bad request, key, permission, model, method, size or content: retrying the same call can't fix them. */
const PERMANENT = new Set([400, 401, 403, 404, 405, 413, 422])
const RETRIED = (status: number) => status === 408 || status === 429 || status >= 500

export function transport(options: GeminiOptions) {
  const { apiKey: defaultKey, baseUrl = 'https://generativelanguage.googleapis.com/', requestTimeoutMs = 100_000, maxRetries = 3, retryBaseDelayMs = 1000 } = options
  if (!/^https?:\/\//.test(baseUrl)) throw new TypeError('The Gemini baseUrl must be an http or https URL.')
  if (!(requestTimeoutMs > 0)) throw new TypeError('The Gemini requestTimeoutMs must be positive.')
  if (!(maxRetries >= 0) || !(retryBaseDelayMs >= 0)) throw new TypeError('The Gemini retry settings must not be negative.')

  const base = baseUrl.replace(/\/+$/, '')

  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms)
      signal?.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true })
    })

  const backoff = (attempt: number, retryAfter: string | null) => {
    const seconds = Number(retryAfter)
    if (retryAfter && Number.isFinite(seconds)) return seconds * 1000
    const date = retryAfter ? Date.parse(retryAfter) : NaN
    if (Number.isFinite(date)) return Math.max(0, date - Date.now())
    return retryBaseDelayMs * 2 ** attempt * (0.5 + Math.random() / 2)
  }

  /** Posts to `models/{model}:{method}` and returns the successful response; every failure is a classified `AiError`. */
  return async function send(model: string, method: string, body: unknown, apiKey?: string, signal?: AbortSignal): Promise<Response> {
    const key = apiKey || defaultKey
    if (!key?.trim()) throw new AiError(GEMINI, 'No Gemini API key: set apiKey on the request or on the provider.', { permanent: true, model })

    for (let attempt = 0; ; attempt++) {
      // The deadline covers the wait for the response to start, not a stream still being read.
      const timeout = new AbortController()
      const timer = setTimeout(() => timeout.abort(new DOMException('The Gemini request timed out.', 'TimeoutError')), requestTimeoutMs)
      let response: Response

      try {
        response = await fetch(`${base}/v1beta/models/${model}:${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
        })
      } catch (error) {
        if (signal?.aborted) throw error

        if (attempt < maxRetries) {
          await wait(backoff(attempt, null), signal)
          continue
        }

        const reason = error instanceof Error ? error.message : String(error)
        throw new AiError(GEMINI, `Could not reach the Gemini endpoint: ${reason}`, { permanent: false, model, cause: error })
      } finally {
        clearTimeout(timer)
      }

      if (response.ok) return response

      const text = await response.text()

      if (RETRIED(response.status) && attempt < maxRetries) {
        await wait(backoff(attempt, response.headers.get('retry-after')), signal)
        continue
      }

      let detail = ''
      try {
        const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message
        if (typeof message === 'string') detail = ` ${message}`
      } catch {
        // Not a JSON error envelope: the status alone will have to do.
      }

      throw new AiError(GEMINI, `Gemini returned ${response.status}.${detail}`, { permanent: PERMANENT.has(response.status), model, status: response.status })
    }
  }
}
