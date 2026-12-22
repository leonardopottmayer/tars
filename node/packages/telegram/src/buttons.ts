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
