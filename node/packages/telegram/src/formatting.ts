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
