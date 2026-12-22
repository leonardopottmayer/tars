import type { TelegramChat } from './incoming.js'
import type { TelegramMessage } from './outgoing.js'

// The Bot API's own shapes, as much of them as is read here.
export interface WireUser {
  id: number
  is_bot?: boolean
  first_name?: string
  last_name?: string
  username?: string
  language_code?: string
}
export interface WireFile {
  file_id: string
  mime_type?: string
  duration?: number
  file_size?: number
  file_name?: string
}
export interface WireMessage {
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
export interface WireUpdate {
  update_id: number
  message?: WireMessage
  callback_query?: { id: string; from: WireUser; data?: string; message?: { message_id: number; chat: WireMessage['chat'] } }
}

/** A message as `sendMessage` takes it. */
export function toSendRequest(m: TelegramMessage): object {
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
