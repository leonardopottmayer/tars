import { contentDigestMatches } from './content-digest.js'
import { field, type HttpSignatureInput, param } from './message.js'
import { signatureBase } from './signature-base.js'
import { isInnerList, readDictionary } from './structured-fields.js'
import type { HttpMessageVerifier, HttpMessageVerifierDeps, HttpSignatureVerification } from './verification.js'

/**
 * A verifier that checks in the order spec/webhooks.md gives: the label, the key, the covered components, the time
 * window, the content digest, then the signature. The first failing step decides the outcome.
 */
export function httpMessageVerifier({ algorithms, keys, now = Date.now }: HttpMessageVerifierDeps): HttpMessageVerifier {
  const invalid = (reason: string): HttpSignatureVerification => ({ outcome: 'invalid', reason })
  return {
    async verify(message, body, policy) {
      const inputField = field(message, 'signature-input')
      const signatureField = field(message, 'signature')

      if (inputField === undefined || signatureField === undefined)
        return invalid('The signature-input or signature field is missing.')

      let list: unknown, signature: unknown
      try {
        list = readDictionary(inputField).get(policy.label)
        signature = readDictionary(signatureField).get(policy.label)
      } catch (e) {
        return invalid(`A signature field is malformed: ${(e as Error).message}`)
      }

      if (!isInnerList(list) || !(signature instanceof Uint8Array))
        return invalid(`The label '${policy.label}' is not in both signature-input and signature.`)

      const parameters = list.parameters.filter((p): p is [string, number | string] => typeof p[1] === 'number' || typeof p[1] === 'string')
      const input: HttpSignatureInput = { label: policy.label, components: list.items, parameters }

      const keyId = param(input, 'keyid')
      const trusted = policy.keys ?? keys
      if (!trusted) throw new Error('No keys to verify with: give the verifier keys, or the policy its own.')

      const key = typeof keyId === 'string' ? await trusted.find(keyId) : undefined
      if (!key) return invalid('The key is missing or not trusted.')

      const alg = param(input, 'alg')
      if (alg !== undefined && alg !== key.algorithm) return invalid(`The alg parameter '${alg}' is not the key's algorithm.`)

      if (policy.allowedAlgorithms && !policy.allowedAlgorithms.includes(key.algorithm))
        return invalid(`The algorithm '${key.algorithm}' is not allowed.`)

      const algorithm = algorithms.find(key.algorithm)
      if (!algorithm) return invalid(`The algorithm '${key.algorithm}' is not registered.`)

      const uncovered = policy.requiredComponents?.find((c) => !input.components.includes(c))
      if (uncovered) return invalid(`The component ${uncovered} is required but not covered.`)

      const created = param(input, 'created')
      if (typeof created !== 'number') return invalid('The created parameter is missing.')

      const seconds = Math.floor(now() / 1000)
      if (Math.abs(seconds - created) > Math.floor((policy.toleranceMs ?? 300_000) / 1000))
        return { outcome: 'out-of-time', reason: 'created is outside the tolerance.' }

      const expires = param(input, 'expires')
      if (typeof expires === 'number' && seconds >= expires) return { outcome: 'out-of-time', reason: 'The signature expired.' }

      if (input.components.includes('"content-digest"')) {
        const digest = field(message, 'content-digest')
        if (digest === undefined || !contentDigestMatches(digest, body)) return invalid('The content digest does not match the body.')
      }

      let base: string
      try {
        base = signatureBase(message, input)
      } catch (e) {
        return invalid((e as Error).message)
      }

      return algorithm.verify(Buffer.from(base, 'ascii'), signature, key)
        ? { outcome: 'valid', key }
        : invalid('The signature does not verify.')
    },
  }
}
