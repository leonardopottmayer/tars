import { type TelegramClient, telegramClient } from './client.js'
import { TelegramError } from './errors.js'
import type { TelegramBotOptions } from './options.js'

/** The bot name `telegramBots(...).get()` resolves without an argument. */
export const DEFAULT_BOT = 'default'

/**
 * Several bots by name, each with its own token (one consumer per token, so they never collide): for example a
 * `notifications` bot that only sends and an `assistant` bot that also polls. Every bot is checked here, at startup.
 */
export function telegramBots(bots: Record<string, TelegramBotOptions>): { get(name?: string): TelegramClient } {
  const clients = new Map(Object.entries(bots).map(([name, options]) => [name.toLowerCase(), telegramClient(options)]))
  return {
    get(name = DEFAULT_BOT) {
      const client = clients.get(name.toLowerCase())
      if (!client) throw new TelegramError('getClient', `No Telegram bot is configured under '${name}'.`, { permanent: true })
      return client
    },
  }
}
