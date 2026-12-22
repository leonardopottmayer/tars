import type { InlineButton } from './buttons.js'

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
