import { botApi } from './bot-api.js'
import { isPermanentTelegramError, TelegramError } from './errors.js'
import type { TelegramUpdate } from './incoming.js'
import type { TelegramBotOptions } from './options.js'
import type { TelegramMessage, TelegramSendResult, TelegramVoice } from './outgoing.js'
import { parseUpdate } from './parse-update.js'
import { toSendRequest, type WireMessage, type WireUpdate } from './wire.js'

/**
 * The Telegram Bot API for one bot. Stateless: the polling offset, the queue and the retries are the caller's. Every
 * failure is a `TelegramError` that says whether a retry can help. The token never appears in an error message.
 */
export interface TelegramClient {
  sendMessage(message: TelegramMessage): Promise<TelegramSendResult>
  /** Uploads a voice note (`sendVoice`). */
  sendVoice(voice: TelegramVoice): Promise<TelegramSendResult>
  /** Stops the spinner on the button: call it within a few seconds of the callback, whatever happens next. */
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>
  /**
   * Long-polls for updates from `offset` (the last seen `updateId + 1`, which confirms the earlier ones). Answers as soon
   * as one arrives, or empty after `pollTimeoutSeconds`. One consumer per token, and not while a webhook is set: both
   * are a permanent 409. Telegram keeps unconfirmed updates for 24 hours.
   */
  getUpdates(offset: number, pollTimeoutSeconds: number, signal?: AbortSignal): Promise<TelegramUpdate[]>
  /** The content of a received file, in memory: fine under the public API's 20 MB limit, not for a self-hosted server's 2 GB. */
  downloadFile(fileId: string): Promise<Uint8Array>
  /** Telegram sends `secretToken` back in `X-Telegram-Bot-Api-Secret-Token`: check it with `isValidSecretToken`. */
  setWebhook(url: string | URL, secretToken: string): Promise<void>
  /** Removes the webhook, which turns `getUpdates` back on. */
  deleteWebhook(): Promise<void>
}

export function telegramClient(options: TelegramBotOptions): TelegramClient {
  const { token, base, requestTimeoutMs, pollTimeoutGraceMs, request, call } = botApi(options)

  const sent = (chatId: string | number, wire: WireMessage): TelegramSendResult => ({ chatId, messageId: wire.message_id, sentAt: new Date(wire.date * 1000) })

  return {
    async sendMessage(message) {
      return sent(message.chatId, await call<WireMessage>('sendMessage', toSendRequest(message)))
    },
    async sendVoice(voice) {
      // A file goes up as multipart: the one call here whose body is not JSON.
      const form = new FormData()
      form.set('chat_id', String(voice.chatId))
      form.set('voice', new Blob([voice.audio], { type: 'audio/ogg' }), 'voice.ogg')
      if (voice.durationSeconds !== undefined) form.set('duration', String(Math.ceil(voice.durationSeconds)))
      if (voice.caption) form.set('caption', voice.caption)

      return sent(voice.chatId, await call<WireMessage>('sendVoice', form))
    },
    async answerCallbackQuery(callbackQueryId, text) {
      if (!callbackQueryId.trim()) throw new TypeError('The callback query id is required.')
      await call<boolean>('answerCallbackQuery', { callback_query_id: callbackQueryId, ...(text !== undefined ? { text } : {}) })
    },
    async getUpdates(offset, pollTimeoutSeconds, signal) {
      if (!(pollTimeoutSeconds >= 0)) throw new RangeError('The poll timeout must not be negative.')
      const timeout = Math.floor(pollTimeoutSeconds)
      const updates = await call<WireUpdate[]>('getUpdates', { offset, timeout }, timeout * 1000 + pollTimeoutGraceMs, signal)
      return updates.map(parseUpdate)
    },
    async downloadFile(fileId) {
      if (!fileId.trim()) throw new TypeError('The file id is required.')

      const file = await call<{ file_path?: string }>('getFile', { file_id: fileId })
      if (!file.file_path) throw new TelegramError('getFile', `Telegram returned no file path for file id '${fileId}'.`, { permanent: true })

      const response = await request('getFile', `${base}/file/bot${token}/${file.file_path}`, {}, requestTimeoutMs)
      if (!response.ok)
        throw new TelegramError('getFile', `Downloading file '${fileId}' failed with HTTP ${response.status}.`, {
          permanent: isPermanentTelegramError(response.status),
          errorCode: response.status,
        })

      return new Uint8Array(await response.arrayBuffer())
    },
    async setWebhook(url, secretToken) {
      if (!secretToken.trim()) throw new TypeError('The webhook secret token is required.')
      await call<boolean>('setWebhook', { url: new URL(url).toString(), secret_token: secretToken })
    },
    async deleteWebhook() {
      await call<boolean>('deleteWebhook', {})
    },
  }
}
