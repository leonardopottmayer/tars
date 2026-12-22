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
