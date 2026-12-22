/** The header names of spec/webhooks.md. */
export const WebhookHeaders = {
  Id: 'webhook-id',
  Timestamp: 'webhook-timestamp',
  Signature: 'webhook-signature',
  ContentDigest: 'content-digest',
  SignatureInput: 'signature-input',
  HttpSignature: 'signature',
} as const

/** The default tolerance: 5 minutes either way. */
export const DEFAULT_TOLERANCE_MS = 5 * 60_000

/** A header field, name and value; the order is kept. */
export type HeaderField = [name: string, value: string]

/** One attempt to send a webhook: the bytes of the body are signed and sent as they are. */
export interface OutgoingWebhook {
  /** The message id (`webhook-id`): the event id, the same on every attempt. */
  id: string
  /** When this attempt is signed (`webhook-timestamp`). */
  timestamp: Date
  /** The endpoint's URL. */
  url: string
  body: Uint8Array
  /** Default `application/json`. */
  contentType?: string
}

/** A webhook as it arrived: the method, the full URL, the header fields in order and the raw body. */
export interface IncomingWebhook {
  method: string
  url: string
  headers: HeaderField[]
  body: Uint8Array
}

/** The value of a header field, its repeated lines joined with `, `. */
export const header = (headers: HeaderField[], name: string) => {
  const values = headers.filter(([k]) => k.toLowerCase() === name).map(([, v]) => v)
  return values.length ? values.join(', ') : undefined
}
