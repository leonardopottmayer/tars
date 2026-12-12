import { type AwilixContainer, asFunction, Lifetime as AwilixLifetime } from 'awilix'
import type { Descriptor } from './index.js'

const LIFETIME = { singleton: AwilixLifetime.SINGLETON, scoped: AwilixLifetime.SCOPED, transient: AwilixLifetime.TRANSIENT }

/**
 * Registers descriptors in an Awilix container under each token's `name`. A later registration of the same token
 * replaces an earlier one, so an application registers its overrides after a family's descriptors.
 */
export function registerDescriptors(container: AwilixContainer, descriptors: readonly Descriptor[]): AwilixContainer {
  for (const d of descriptors) {
    container.register(
      d.token.name,
      asFunction((cradle: Record<string, unknown>) => d.factory(...d.inject.map((t) => cradle[t.name])))
        .proxy()
        .setLifetime(LIFETIME[d.lifetime]),
    )
  }
  return container
}
