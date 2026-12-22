import type { PasskeyChallenge } from './models.js'
import type { PasskeyCeremonyStore } from './stores.js'

/**
 * Ceremonies in process memory: fine for one instance, where a restart only means trying again. Several instances
 * need a shared store. Expired ceremonies are dropped as new ones come in.
 */
export function memoryPasskeyCeremonyStore(now: () => number = Date.now): PasskeyCeremonyStore {
  const open = new Map<string, { challenge: PasskeyChallenge; expiresAt: number }>()
  return {
    async store(ceremonyId, challenge, expiresAt) {
      for (const [id, entry] of open) if (entry.expiresAt <= now()) open.delete(id)
      open.set(ceremonyId, { challenge, expiresAt: expiresAt.getTime() })
    },
    async take(ceremonyId) {
      const entry = open.get(ceremonyId)
      open.delete(ceremonyId)
      return entry && entry.expiresAt > now() ? entry.challenge : undefined
    },
  }
}
