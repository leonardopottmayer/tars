/** A Bot API call failed. `permanent` is what callers act on: retrying a permanent failure fails the same way forever. */
export class TelegramError extends Error {
  /** The Bot API method that failed, for example `sendMessage`. */
  readonly method: string
  /** The chat is gone, the bot is blocked, the token is wrong, the request is malformed: stop retrying. */
  readonly permanent: boolean
  /** The Bot API `error_code`, when Telegram answered. */
  readonly errorCode: number | undefined
  /** How long Telegram asked to wait, on a 429. */
  readonly retryAfterSeconds: number | undefined

  constructor(method: string, message: string, init: { permanent: boolean; errorCode?: number; retryAfterSeconds?: number; cause?: unknown }) {
    super(message, { cause: init.cause })
    this.name = 'TelegramError'
    this.method = method
    this.permanent = init.permanent
    this.errorCode = init.errorCode
    this.retryAfterSeconds = init.retryAfterSeconds
  }
}

/** Every 4xx but 429 is permanent: the request itself is the problem. 429 and 5xx are worth a retry. */
export const isPermanentTelegramError = (code: number | undefined): boolean => code !== undefined && code >= 400 && code < 500 && code !== 429
