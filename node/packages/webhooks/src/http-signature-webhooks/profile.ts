/**
 * The RFC 9421 webhook profile: the label, the covered components in order, the `tag` parameter and the content
 * digest algorithm. An application passes its own to change it.
 */
export interface HttpSignatureWebhookProfile {
  label: string
  components: string[]
  tag: string
  digestAlgorithm: string
}

/** The profile of spec/webhooks.md. */
export const defaultWebhookProfile: Readonly<HttpSignatureWebhookProfile> = Object.freeze({
  label: 'webhook',
  components: ['"@method"', '"@authority"', '"@path"', '"@query"', '"content-type"', '"content-digest"', '"webhook-id"'],
  tag: 'tars-webhook',
  digestAlgorithm: 'sha-256',
})
