import { randomBytes } from 'node:crypto'

/** The `SecretProtector` context of an endpoint's secret: `tars.webhooks.{endpointId}`. */
export const protectionContext = (endpointId: string): string => `tars.webhooks.${endpointId}`

/** A new Standard Webhooks `v1` secret: `whsec_` and 32 random bytes in base64. */
export const newStandardSecret = (): string => `whsec_${randomBytes(32).toString('base64')}`
