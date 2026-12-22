import { AiError } from './errors.js'

/**
 * Clients by provider name (`gemini`, ...), so one application hosts several and picks one per call, typically from
 * the user's profile. An unknown name is a permanent `AiError`.
 */
export function aiProviders<T>(clients: Record<string, T>): { get(provider: string): T } {
  return {
    get(provider) {
      if (!Object.hasOwn(clients, provider)) throw new AiError(provider, `No AI provider is registered under '${provider}'.`, { permanent: true })
      return clients[provider]!
    },
  }
}
