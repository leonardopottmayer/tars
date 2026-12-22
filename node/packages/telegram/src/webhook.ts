import { timingSafeEqual } from 'node:crypto'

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
