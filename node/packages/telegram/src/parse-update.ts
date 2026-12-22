import type { TelegramIncomingMessage, TelegramMedia, TelegramSender, TelegramUpdate } from './incoming.js'
import type { WireFile, WireMessage, WireUpdate, WireUser } from './wire.js'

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
