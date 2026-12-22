import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const NONCE = 12
const TAG = 16
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** Thrown when a value can't be unprotected: malformed, an unknown key version, or a tag that doesn't verify. */
export class SecretProtectionError extends Error {
  override name = 'SecretProtectionError'
}

/** Encrypts secrets kept at rest (spec/protected-data.md). */
export interface SecretProtector {
  /** Encrypts under the active key, bound to `context` (where the value is stored; default none). */
  protect(plaintext: string, context?: string): string
  /** Decrypts a value from `protect`, with the same `context`; throws `SecretProtectionError` otherwise. */
  unprotect(value: string, context?: string): string
}

export interface SecretProtectorOptions {
  /** The keys, by version label: base64, 32 bytes each. Old keys stay here until nothing they encrypted is left. */
  keys: Record<string, string>
  /** The version new values are encrypted under. */
  activeKeyVersion: string
}

/**
 * AES-256-GCM with a fresh nonce per value, stamped with the key's version: `{version}.{base64(nonce ‖ ciphertext ‖
 * tag)}`, the same format as the .NET packages. Throws at once on a missing or malformed key.
 */
export function secretProtector(options: SecretProtectorOptions): SecretProtector {
  const keys = new Map<string, Buffer>()
  for (const [version, material] of Object.entries(options.keys)) {
    if (!version || version.includes('.')) throw new TypeError(`Data protection key version '${version}' can't be empty or contain '.'.`)
    const key = BASE64.test(material) ? Buffer.from(material, 'base64') : undefined
    if (key?.length !== 32) throw new TypeError(`Data protection key '${version}' must be 32 bytes of base64.`)
    keys.set(version, key)
  }

  const active = keys.get(options.activeKeyVersion)
  if (!active) throw new TypeError(`The active key version '${options.activeKeyVersion}' is not among the keys.`)

  return {
    protect(plaintext, context = '') {
      const nonce = randomBytes(NONCE)
      const cipher = createCipheriv('aes-256-gcm', active, nonce).setAAD(Buffer.from(context, 'utf8'))
      const sealed = Buffer.concat([nonce, cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()])
      return `${options.activeKeyVersion}.${sealed.toString('base64')}`
    },
    unprotect(value, context = '') {
      const dot = value.indexOf('.')
      if (dot <= 0) throw new SecretProtectionError('Protected value is malformed: missing key-version prefix.')

      const version = value.slice(0, dot)
      const key = keys.get(version)
      if (!key) throw new SecretProtectionError(`Protected value references key version '${version}', which is not configured.`)

      const body = value.slice(dot + 1)
      if (!BASE64.test(body)) throw new SecretProtectionError('Protected value is malformed: payload is not valid base64.')

      const payload = Buffer.from(body, 'base64')
      if (payload.length < NONCE + TAG) throw new SecretProtectionError('Protected value is malformed: payload is too short.')

      try {
        const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, NONCE)).setAAD(Buffer.from(context, 'utf8'))
        decipher.setAuthTag(payload.subarray(payload.length - TAG))
        return Buffer.concat([decipher.update(payload.subarray(NONCE, payload.length - TAG)), decipher.final()]).toString('utf8')
      } catch (error) {
        throw new SecretProtectionError('Protected value failed authentication: wrong key, wrong context or tampered value.', { cause: error })
      }
    },
  }
}
