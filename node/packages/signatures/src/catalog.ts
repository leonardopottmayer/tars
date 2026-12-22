import { defaultSignatureAlgorithms, type SignatureAlgorithm } from './algorithms.js'

/** The algorithms by name. */
export interface SignatureAlgorithmCatalog {
  /** The algorithm named `name`, or undefined when none is registered. */
  find(name: string): SignatureAlgorithm | undefined
  /** The algorithm named `name`; throws, naming the fix, when none is registered. */
  get(name: string): SignatureAlgorithm
}

/**
 * A catalog of `algorithms` (default: the four of the spec). When two share a name the first wins, so an application
 * puts its own before Tars': `signatureAlgorithmCatalog([mine, ...defaultSignatureAlgorithms])`.
 */
export function signatureAlgorithmCatalog(
  algorithms: readonly SignatureAlgorithm[] = defaultSignatureAlgorithms,
): SignatureAlgorithmCatalog {
  const byName = new Map<string, SignatureAlgorithm>()
  for (const a of algorithms) if (!byName.has(a.name)) byName.set(a.name, a)

  return {
    find: (name) => byName.get(name),
    get(name) {
      const a = byName.get(name)
      if (!a) throw new Error(`No signature algorithm '${name}' is registered. Add it to the catalog.`)
      return a
    },
  }
}
