import { describe, expect, it } from 'vitest'
import { TarsError } from '@leonardopottmayer/tars-core'
import { vectors } from '../../../test-support/conformance.js'
import {
  componentValue,
  computeContentDigest,
  contentDigestMatches,
  HttpSignatureError,
  type HttpSignatureInput,
  type HttpSignatureMessage,
  httpMessageSigner,
  httpMessageVerifier,
  signatureBase,
} from '../../http-signatures/src/index.js'
import { inMemoryKeyResolver, type SignatureKey, signatureAlgorithmCatalog } from '../../signatures/src/index.js'
import {
  httpSignatureWebhookSigner,
  httpSignatureWebhookVerifier,
  type IncomingWebhook,
  newStandardSecret,
  standardWebhookSigner,
  standardWebhookVerifier,
} from '../src/index.js'

type Headers = Record<string, string>
type Outcome = { reason: string; fails?: string }
type RawMessage = { method?: string; url?: string; status?: number; headers: [string, string][] }

const v = vectors<{
  standardWebhooks: {
    v1: { reason: string; secret: string; id: string; timestamp: number; body: string; signature: string }[]
    v2a: { reason: string; privateKey: string; endpointId: string; id: string; timestamp: number; body: string; signature: string }[]
    verify: { now: number; endpointId: string; secrets: string[]; publicKeys: string[]; toleranceSeconds: number; cases: (Outcome & { headers: Headers; body: string })[] }
  }
  httpSignatures: {
    keys: Record<string, { alg: string; secret?: string; privateKey?: string; publicKey?: string }>
    messages: Record<string, RawMessage & { body: string }>
    rfcExamples: { label: string; message: string; keyid: string; deterministic: boolean; signatureInput: string; signatureBase: string; signature: string }[]
    components: { message: RawMessage; component: string; value?: string; fails?: true }[]
    profile: { keyid: string; url: string; webhookId: string; created: number; body: string; headers: Headers }[]
    profileVerify: { now: number; cases: (Outcome & { request: { method: string; url: string; headers: Headers; body: string } })[] }
  }
  contentDigests: { body: string; algorithm: string; value: string }[]
}>('webhooks')

const s = v.httpSignatures
const key = (id: string): SignatureKey => {
  const k = s.keys[id]!
  return {
    id,
    algorithm: k.alg,
    ...(k.secret && { secret: Buffer.from(k.secret, 'base64') }),
    ...(k.privateKey && { privateKeyPem: k.privateKey }),
    ...(k.publicKey && { publicKeyPem: k.publicKey }),
  }
}
const algorithms = signatureAlgorithmCatalog()
const keys = inMemoryKeyResolver(Object.keys(s.keys).map(key))
const message = (m: RawMessage): HttpSignatureMessage => ({ method: m.method, targetUri: m.url, status: m.status, headers: m.headers })
const bytes = (text: string) => new TextEncoder().encode(text)
const at = (seconds: number) => () => seconds * 1000

/** Runs `check` and returns the webhook error code it throws, or undefined when it passes. */
async function codeOf(check: () => unknown): Promise<string | undefined> {
  try {
    await check()
    return undefined
  } catch (e) {
    expect(e).toBeInstanceOf(TarsError)
    expect((e as TarsError).status).toBe(401)
    return (e as TarsError).code
  }
}

/** A plain read of the vector's signature-input, enough for the RFC's examples (strings and integers only). */
function parseInput(label: string, signatureInput: string): HttpSignatureInput {
  const value = signatureInput.slice(label.length + 1)
  const close = value.indexOf(')')
  return {
    label,
    components: value.slice(1, close).split(' ').filter(Boolean),
    parameters: value
      .slice(close + 1)
      .split(';')
      .filter(Boolean)
      .map((p) => {
        const [name, raw] = [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]
        return [name, raw.startsWith('"') ? raw.slice(1, -1) : Number(raw)]
      }),
  }
}

describe('Standard Webhooks (spec/conformance/webhooks.json)', () => {
  const signer = standardWebhookSigner()

  it.each(v.standardWebhooks.v1)('signs v1: $reason', (c) => {
    const headers = signer.sign({ id: c.id, timestamp: new Date(c.timestamp * 1000), url: 'https://hooks.example.com/', body: bytes(c.body) }, { keys: [c.secret] })
    expect(headers).toEqual([
      ['webhook-id', c.id],
      ['webhook-timestamp', String(c.timestamp)],
      ['webhook-signature', c.signature],
    ])
  })

  it.each(v.standardWebhooks.v2a)('signs v2a: $reason', (c) => {
    const headers = signer.sign(
      { id: c.id, timestamp: new Date(c.timestamp * 1000), url: 'https://hooks.example.com/', body: bytes(c.body) },
      { keys: [c.privateKey], endpointId: c.endpointId },
    )
    expect(headers[2]).toEqual(['webhook-signature', c.signature])
  })

  const sv = v.standardWebhooks.verify
  const verifier = standardWebhookVerifier({ now: at(sv.now), toleranceMs: sv.toleranceSeconds * 1000 })
  it.each(sv.cases)('verifies: $reason', async (c) => {
    const webhook: IncomingWebhook = { method: 'POST', url: 'https://hooks.example.com/', headers: Object.entries(c.headers), body: bytes(c.body) }
    expect(await codeOf(() => verifier.verify(webhook, { keys: [...sv.secrets, ...sv.publicKeys], endpointId: sv.endpointId }))).toBe(c.fails)
  })

  it('generates a secret that signs and verifies', () => {
    const secret = newStandardSecret()
    const headers = signer.sign({ id: 'msg_1', timestamp: new Date(1_000_000_000), url: 'https://x/', body: bytes('{}') }, { keys: [secret] })
    expect(() =>
      standardWebhookVerifier({ now: () => 1_000_000_000 }).verify({ method: 'POST', url: 'https://x/', headers, body: bytes('{}') }, { keys: [secret] }),
    ).not.toThrow()
  })
})

describe('HTTP Message Signatures (spec/conformance/webhooks.json)', () => {
  it.each(s.rfcExamples)('reproduces the RFC 9421 example $label', (c) => {
    const m = message(s.messages[c.message]!)
    const input = parseInput(c.label, c.signatureInput)
    expect(signatureBase(m, input)).toBe(c.signatureBase)
    const k = key(c.keyid)
    const signature = Buffer.from(c.signature.slice(c.label.length + 2, -1), 'base64')
    expect(algorithms.get(k.algorithm).verify(Buffer.from(c.signatureBase, 'ascii'), signature, k)).toBe(true)
    if (c.deterministic) expect(httpMessageSigner(algorithms).sign(m, input, k).signature).toBe(c.signature)
  })

  it.each(s.components)('reads $component', (c) => {
    if (c.fails) expect(() => componentValue(message(c.message), c.component)).toThrow(HttpSignatureError)
    else expect(componentValue(message(c.message), c.component)).toBe(c.value)
  })

  it.each(s.profile)('signs with the webhook profile: $keyid', (c) => {
    const headers = httpSignatureWebhookSigner(httpMessageSigner(algorithms)).sign(
      { id: c.webhookId, timestamp: new Date(c.created * 1000), url: c.url, body: bytes(c.body) },
      key(c.keyid),
    )
    for (const [name, value] of Object.entries(c.headers).filter(([n]) => n !== 'content-type'))
      expect(Object.fromEntries(headers)[name], name).toBe(value)
  })

  const verifier = httpSignatureWebhookVerifier(httpMessageVerifier({ algorithms, keys, now: at(s.profileVerify.now) }))
  it.each(s.profileVerify.cases)('verifies with the webhook profile: $reason', async (c) => {
    const r = c.request
    expect(await codeOf(() => verifier.verify({ method: r.method, url: r.url, headers: Object.entries(r.headers), body: bytes(r.body) }))).toBe(c.fails)
  })

  it.each(v.contentDigests)('computes and checks the $algorithm content digest', (c) => {
    expect(computeContentDigest(c.algorithm, bytes(c.body))).toBe(c.value)
    expect(contentDigestMatches(c.value, bytes(c.body))).toBe(true)
    expect(contentDigestMatches(c.value, bytes(`${c.body} `))).toBe(false)
  })
})
