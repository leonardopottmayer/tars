import { type AdapterPayload, errors } from 'oidc-provider'
import type { TarsAdapter } from './adapter.js'

/** panva's adapter in memory, for one process, tests and development. */
export function memoryAdapter(now: () => number = Date.now) {
  const entries = new Map<string, { payload: AdapterPayload; expiresAt: number }>()
  const index = new Map<string, string>()

  return class MemoryAdapter implements TarsAdapter {
    constructor(readonly name: string) {}
    key = (id: string) => `${this.name}:${id}`
    async upsert(id: string, payload: AdapterPayload, expiresIn?: number) {
      entries.set(this.key(id), { payload, expiresAt: expiresIn ? now() + expiresIn * 1000 : Infinity })
      if (payload.grantId) index.set(`grant:${payload.grantId}:${this.key(id)}`, this.key(id))
      if (payload.userCode) index.set(`user:${payload.userCode}`, this.key(id))
      if (payload.uid) index.set(`uid:${this.name}:${payload.uid}`, this.key(id))
    }
    async find(id: string) {
      return read(this.key(id))
    }
    findByUserCode = async (userCode: string) => read(index.get(`user:${userCode}`))
    findByUid = async (uid: string) => read(index.get(`uid:${this.name}:${uid}`))
    async consume(id: string) {
      const entry = entries.get(this.key(id))
      // panva ignores what this returns: refusing here keeps a second concurrent redemption from passing.
      if (!entry || entry.payload.consumed) throw new errors.InvalidGrant(`${this.name} already consumed`)
      entry.payload.consumed = Math.floor(now() / 1000)
    }
    async destroy(id: string) {
      entries.delete(this.key(id))
    }
    async revokeByGrantId(grantId: string) {
      for (const [k, target] of index) if (k.startsWith(`grant:${grantId}:`)) entries.delete(target)
    }
    // ponytail: scans every entry; fine for the one process this adapter is for.
    async revokeByAccountAndClient(accountId: string, clientId: string) {
      for (const [k, { payload }] of entries) if (payload.accountId === accountId && payload.clientId === clientId) entries.delete(k)
    }
    // No await between the check and the write, so no other call runs in between.
    async insertOnce(id: string, payload: AdapterPayload, expiresIn: number) {
      if (read(this.key(id))) return false
      entries.set(this.key(id), { payload, expiresAt: now() + expiresIn * 1000 })
      return true
    }
    async existsFor(accountId: string, clientId: string) {
      for (const [k, { payload }] of entries) if (k.startsWith(`${this.name}:`) && payload.accountId === accountId && payload.clientId === clientId && read(k)) return true
      return false
    }
    async prune() {
      for (const key of [...entries.keys()]) read(key)
    }
  }

  function read(key: string | undefined) {
    const entry = key ? entries.get(key) : undefined
    if (!entry) return undefined
    if (entry.expiresAt > now()) return entry.payload
    entries.delete(key!)
    return undefined
  }
}
