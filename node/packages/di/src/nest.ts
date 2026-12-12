import { type FactoryProvider, Scope } from '@nestjs/common'
import type { Descriptor } from './index.js'

const SCOPE = { singleton: Scope.DEFAULT, scoped: Scope.REQUEST, transient: Scope.TRANSIENT }

/**
 * NestJS providers for descriptors, keyed by each token's `key`: put them in a module's `providers` (and `exports`)
 * and inject with `@Inject(TOKEN.key)`.
 */
export const toProviders = (descriptors: readonly Descriptor[]): FactoryProvider[] =>
  descriptors.map((d) => ({
    provide: d.token.key,
    useFactory: d.factory,
    inject: d.inject.map((t) => t.key),
    scope: SCOPE[d.lifetime],
  }))
