export interface TelegramBotOptions {
  /** The token from BotFather. */
  token: string
  /** Only for a self-hosted Bot API server. Default `https://api.telegram.org`. */
  apiBaseUrl?: string
  /** Every call but the long poll. Default 30 seconds. */
  requestTimeoutMs?: number
  /** Added to the poll timeout, so a long poll is never cut off by its own request. Default 10 seconds. */
  pollTimeoutGraceMs?: number
}
