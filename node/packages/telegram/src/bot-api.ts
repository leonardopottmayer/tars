import { isPermanentTelegramError, TelegramError } from './errors.js'
import type { TelegramBotOptions } from './options.js'

/** Calls the Bot API for one bot: `call` posts a method and unwraps its result; `request` fetches with the timeout. */
export function botApi(options: TelegramBotOptions) {
  const { token, apiBaseUrl = 'https://api.telegram.org', requestTimeoutMs = 30_000, pollTimeoutGraceMs = 10_000 } = options
  if (!token?.trim()) throw new TypeError('The Telegram bot token is required.')
  if (!/^https?:\/\//.test(apiBaseUrl)) throw new TypeError('The Telegram apiBaseUrl must be an http or https URL.')
  if (!(requestTimeoutMs > 0)) throw new TypeError('The Telegram requestTimeoutMs must be positive.')
  if (!(pollTimeoutGraceMs >= 0)) throw new TypeError('The Telegram pollTimeoutGraceMs must not be negative.')

  const base = apiBaseUrl.replace(/\/+$/, '')

  async function request(method: string, url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs)
    try {
      return await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch (error) {
      if (signal?.aborted) throw error
      // Unreachable host, DNS, TLS or our own timeout: nothing says the request was bad. Never the URL: it holds the token.
      const reason = error instanceof Error ? (error.name === 'TimeoutError' ? 'timed out' : error.message) : String(error)
      throw new TelegramError(method, `Could not reach the Telegram Bot API: ${reason}`, { permanent: false, cause: error })
    }
  }

  async function call<T>(method: string, body: object | FormData, timeoutMs = requestTimeoutMs, signal?: AbortSignal): Promise<T> {
    const init: RequestInit =
      body instanceof FormData ? { method: 'POST', body } : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }

    const response = await request(method, `${base}/bot${token}/${method}`, init, timeoutMs, signal)
    let payload: { ok?: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } }

    try {
      payload = (await response.json()) as typeof payload
    } catch (error) {
      throw new TelegramError(method, `Telegram returned a body that is not a Bot API response (HTTP ${response.status}).`, {
        permanent: false,
        errorCode: response.status,
        cause: error,
      })
    }

    if (!payload.ok) {
      const code = payload.error_code ?? response.status
      throw new TelegramError(method, `Telegram rejected ${method} with error ${code}: ${payload.description?.trim() || '(no description)'}`, {
        permanent: isPermanentTelegramError(code),
        errorCode: code,
        ...(payload.parameters?.retry_after !== undefined ? { retryAfterSeconds: payload.parameters.retry_after } : {}),
      })
    }

    if (payload.result === undefined || payload.result === null)
      throw new TelegramError(method, 'Telegram reported success but returned no result.', { permanent: false })

    return payload.result
  }

  return { token, base, requestTimeoutMs, pollTimeoutGraceMs, request, call }
}
