import { timingSafeEqual } from 'node:crypto'

// ---- Models -------------------------------------------------------------------------------------------------------

/** A callback button posts `callbackData` back to the bot; a link button opens `url` and never reaches it. */
export type InlineButton = { label: string; callbackData: string; url?: never } | { label: string; url: string; callbackData?: never }

/** The Bot API limit for `callback_data`, in UTF-8 bytes: it holds a key, not a payload. */
export const MAX_CALLBACK_DATA_BYTES = 64

/** A button that posts `callbackData` back. Refuses data over 64 UTF-8 bytes, which Telegram would reject at send time. */
export function callbackButton(label: string, callbackData: string): InlineButton {
  if (!label.trim()) throw new TypeError('Button label must not be empty.')
  if (!callbackData) throw new TypeError('Callback data must not be empty.')
  const bytes = Buffer.byteLength(callbackData)
  if (bytes > MAX_CALLBACK_DATA_BYTES)
    throw new TypeError(`Callback data is ${bytes} UTF-8 bytes; Telegram allows at most ${MAX_CALLBACK_DATA_BYTES}. Store the payload and use its id.`)
  return { label, callbackData }
}

/** A button that opens `url`. */
export function linkButton(label: string, url: string | URL): InlineButton {
  if (!label.trim()) throw new TypeError('Button label must not be empty.')
  return { label, url: new URL(url).toString() }
}

/** One outbound message. `text` must already be escaped for `parseMode` (`escapeMarkdownV2`, `escapeHtml`). */
export interface TelegramMessage {
  /** The numeric chat id, or `@channelusername`. */
  chatId: string | number
  text: string
  parseMode?: 'MarkdownV2' | 'HTML'
  /** Rows of buttons under the text. */
  keyboard?: readonly (readonly InlineButton[])[]
  disableNotification?: boolean
  disableLinkPreview?: boolean
  replyToMessageId?: number
}

/** A voice note: OGG with Opus (MP3 and M4A also work). `caption` is plain text, up to 1024 characters. */
export interface TelegramVoice {
  chatId: string | number
  audio: Uint8Array
  durationSeconds?: number
  caption?: string
}

/** `messageId` is what a later reply's `replyToMessageId` points at. */
export interface TelegramSendResult {
  chatId: string | number
  messageId: number
  sentAt: Date
}

/** One inbound update. `message` or `callbackQuery` is set; neither for kinds not modelled here: confirm and ignore those. */
export interface TelegramUpdate {
  updateId: number
  message?: TelegramIncomingMessage
  callbackQuery?: TelegramCallbackQuery
}

/** Text, media, or both (a caption arrives as `text`). An album arrives as one message per file, sharing `mediaGroupId`. */
export interface TelegramIncomingMessage {
  messageId: number
  chat: TelegramChat
  from?: TelegramSender
  sentAt: Date
  text?: string
  media?: TelegramMedia
  replyToMessageId?: number
  mediaGroupId?: string
}

/** An inline button press; `data` is the button's callback data. */
export interface TelegramCallbackQuery {
  id: string
  from: TelegramSender
  data?: string
  chat?: TelegramChat
  messageId?: number
}

export interface TelegramChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
}

/** Ids are stable; usernames are not. */
export interface TelegramSender {
  id: number
  username?: string
  firstName?: string
  lastName?: string
  languageCode?: string
  isBot: boolean
}

/** A file on a message; `fileId` is what `downloadFile` takes. */
export interface TelegramMedia {
  kind: 'voice' | 'audio' | 'photo' | 'video' | 'video-note' | 'document'
  fileId: string
  mimeType?: string
  durationSeconds?: number
  fileSizeBytes?: number
  fileName?: string
}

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

// ---- Client -------------------------------------------------------------------------------------------------------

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

// ---- Helpers ------------------------------------------------------------------------------------------------------

const MARKDOWN_V2_RESERVED = /[_*[\]()~`>#+\-=|{}.!\\]/g

/** Escapes text for MarkdownV2: Telegram rejects the whole message over one unescaped `.` or `-`. */
export const escapeMarkdownV2 = (text: string | null | undefined): string => (text ?? '').replace(MARKDOWN_V2_RESERVED, '\\$&')

/** Escapes text for the Bot API's HTML subset: only `&`, `<` and `>`. */
export const escapeHtml = (text: string | null | undefined): string =>
  (text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Reads `/command`, `/command argument` and the group form `/command@bot`: the command lowercased, without slash or bot. */
export function parseCommand(text: string | null | undefined): { command: string; argument?: string } | undefined {
  const trimmed = text?.trimStart() ?? ''
  if (trimmed.length < 2 || trimmed[0] !== '/') return undefined
  const space = trimmed.indexOf(' ')
  let token = space < 0 ? trimmed.slice(1) : trimmed.slice(1, space)
  const rest = space < 0 ? '' : trimmed.slice(space + 1).trim()
  const at = token.indexOf('@')
  if (at >= 0) token = token.slice(0, at)
  if (!token) return undefined
  return { command: token.toLowerCase(), ...(rest ? { argument: rest } : {}) }
}

/** The header Telegram sends the webhook's secret token in. */
export const SECRET_TOKEN_HEADER = 'X-Telegram-Bot-Api-Secret-Token'

/**
 * Compares the header with the secret in constant time: the webhook is anonymous, so this is its only authentication.
 * False when either is missing, so a misconfigured endpoint fails closed.
 */
export function isValidSecretToken(header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false
  const a = Buffer.from(header)
  const b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

// ---- Wire ---------------------------------------------------------------------------------------------------------

interface WireUser {
  id: number
  is_bot?: boolean
  first_name?: string
  last_name?: string
  username?: string
  language_code?: string
}
interface WireFile {
  file_id: string
  mime_type?: string
  duration?: number
  file_size?: number
  file_name?: string
}
interface WireMessage {
  message_id: number
  date: number
  chat: { id: number; type: TelegramChat['type'] }
  from?: WireUser
  text?: string
  caption?: string
  reply_to_message?: { message_id: number }
  media_group_id?: string
  voice?: WireFile
  audio?: WireFile
  video_note?: WireFile
  video?: WireFile
  document?: WireFile
  photo?: WireFile[]
}
interface WireUpdate {
  update_id: number
  message?: WireMessage
  callback_query?: { id: string; from: WireUser; data?: string; message?: { message_id: number; chat: WireMessage['chat'] } }
}

const sender = (u: WireUser): TelegramSender => ({
  id: u.id,
  isBot: u.is_bot ?? false,
  ...(u.username !== undefined && { username: u.username }),
  ...(u.first_name !== undefined && { firstName: u.first_name }),
  ...(u.last_name !== undefined && { lastName: u.last_name }),
  ...(u.language_code !== undefined && { languageCode: u.language_code }),
})

const toMedia = (f: WireFile, kind: TelegramMedia['kind']): TelegramMedia => ({
  kind,
  fileId: f.file_id,
  ...(f.mime_type !== undefined && { mimeType: f.mime_type }),
  ...(f.duration !== undefined && { durationSeconds: f.duration }),
  ...(f.file_size !== undefined && { fileSizeBytes: f.file_size }),
  ...(f.file_name !== undefined && { fileName: f.file_name }),
})

/** Telegram sets one of these; the order only decides a shape never seen. Photos come in every size, the original last. */
function media(m: WireMessage): TelegramMedia | undefined {
  if (m.voice) return toMedia(m.voice, 'voice')
  if (m.audio) return toMedia(m.audio, 'audio')
  if (m.video_note) return toMedia(m.video_note, 'video-note')
  if (m.video) return toMedia(m.video, 'video')
  if (m.document) return toMedia(m.document, 'document')
  if (m.photo?.length) return toMedia(m.photo.at(-1)!, 'photo')
  return undefined
}

function incoming(m: WireMessage): TelegramIncomingMessage {
  const text = m.text ?? m.caption
  const file = media(m)
  return {
    messageId: m.message_id,
    chat: { id: m.chat.id, type: m.chat.type },
    ...(m.from && { from: sender(m.from) }),
    sentAt: new Date(m.date * 1000),
    ...(text !== undefined && { text }),
    ...(file && { media: file }),
    ...(m.reply_to_message && { replyToMessageId: m.reply_to_message.message_id }),
    ...(m.media_group_id !== undefined && { mediaGroupId: m.media_group_id }),
  }
}

/** Normalizes a raw update: what `getUpdates` returns, and what a webhook endpoint does with the JSON body it receives. */
export function parseUpdate(raw: unknown): TelegramUpdate {
  const u = raw as WireUpdate
  const q = u.callback_query
  return {
    updateId: u.update_id,
    ...(u.message && { message: incoming(u.message) }),
    ...(q && {
      callbackQuery: {
        id: q.id,
        from: sender(q.from),
        ...(q.data !== undefined && { data: q.data }),
        ...(q.message && { chat: { id: q.message.chat.id, type: q.message.chat.type }, messageId: q.message.message_id }),
      },
    }),
  }
}

function toSendRequest(m: TelegramMessage): object {
  return {
    chat_id: m.chatId,
    text: m.text,
    ...(m.parseMode && { parse_mode: m.parseMode }),
    ...(m.disableNotification && { disable_notification: true }),
    ...(m.disableLinkPreview && { link_preview_options: { is_disabled: true } }),
    ...(m.replyToMessageId !== undefined && { reply_parameters: { message_id: m.replyToMessageId } }),
    ...(m.keyboard && {
      reply_markup: {
        inline_keyboard: m.keyboard.map((row) => row.map((b) => (b.url ? { text: b.label, url: b.url } : { text: b.label, callback_data: b.callbackData }))),
      },
    }),
  }
}
