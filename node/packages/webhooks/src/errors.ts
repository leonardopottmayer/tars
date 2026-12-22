import { TarsError } from '@leonardopottmayer/tars-core'

/** The error codes of spec/webhooks.md; both answer 401. */
export const WebhookErrorCodes = {
  InvalidSignature: 'Tars.Webhooks.InvalidSignature',
  TimestampOutOfRange: 'Tars.Webhooks.TimestampOutOfRange',
} as const

export const invalidSignature = () =>
  new TarsError('unauthorized', { code: WebhookErrorCodes.InvalidSignature, detail: 'The webhook signature is missing or not valid.' })
export const timestampOutOfRange = () =>
  new TarsError('unauthorized', { code: WebhookErrorCodes.TimestampOutOfRange, detail: 'The webhook timestamp is outside the tolerance.' })
