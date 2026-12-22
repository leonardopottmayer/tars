import { isValidKey } from './keys.js'

/** A permission as declared in code: one action on one resource of one module (spec/permissions.md). */
export interface PermissionDefinition {
  /** `module.resource.action`, like `finances.cards.delete`. */
  readonly key: string
  readonly module: string
  readonly resource: string
  readonly action: string
  /** The feature flag that must be on before the permission is checked. */
  readonly feature?: string
  /** Keys this one depends on: every action of a resource that declares `read` requires it. */
  readonly requires: readonly string[]
}

/** Every permission the service declares, validated when built. */
export interface PermissionCatalog {
  readonly definitions: readonly PermissionDefinition[]
  /** The permission with this key, or `undefined` when it was never declared. */
  find(key: string): PermissionDefinition | undefined
}

export interface PermissionBuilder {
  /** Starts a module; `feature` applies to its resources unless one sets its own. */
  module(name: string, options?: { feature?: string }): PermissionBuilder
  /** Starts a resource of the current module. */
  resource(name: string, options?: { feature?: string }): PermissionBuilder
  /** `read`, `create`, `update` and `delete`. */
  crud(): PermissionBuilder
  read(): PermissionBuilder
  create(): PermissionBuilder
  update(): PermissionBuilder
  delete(): PermissionBuilder
  /** Any other actions. */
  actions(...names: string[]): PermissionBuilder
}

/**
 * Declares the service's permissions and validates them: every key valid and declared once.
 *
 * ```ts
 * const catalog = permissionCatalog((p) => p
 *   .module('finances', { feature: 'finances' })
 *   .resource('cards').crud()
 *   .resource('imports', { feature: 'finances.import' }).actions('run', 'read'))
 * ```
 */
export function permissionCatalog(declare: (p: PermissionBuilder) => unknown): PermissionCatalog {
  const declared: Omit<PermissionDefinition, 'requires'>[] = []
  let module: { name: string; feature?: string } | undefined
  let resource: { name: string; feature?: string } | undefined
  const add = (...names: string[]) => {
    if (!module || !resource) throw new TypeError('Declare a module and a resource before their actions.')

    for (const action of names) {
      const key = `${module.name}.${resource.name}.${action}`
      if (!isValidKey(key)) throw new TypeError(`Permission key '${key}' is not module.resource.action.`)
      if (declared.some((d) => d.key === key)) throw new TypeError(`Permission '${key}' is declared twice.`)
      const feature = resource.feature ?? module.feature
      declared.push({ key, module: module.name, resource: resource.name, action, ...(feature ? { feature } : {}) })
    }

    return builder
  }

  const builder: PermissionBuilder = {
    module(name, options = {}) {
      module = { name, ...options }
      resource = undefined
      return builder
    },
    resource(name, options = {}) {
      if (!module) throw new TypeError(`Resource '${name}' is declared before any module.`)
      resource = { name, ...options }
      return builder
    },
    crud: () => add('read', 'create', 'update', 'delete'),
    read: () => add('read'),
    create: () => add('create'),
    update: () => add('update'),
    delete: () => add('delete'),
    actions: (...names) => add(...names),
  }

  declare(builder)

  const definitions = declared.map((d): PermissionDefinition => {
    const read = `${d.module}.${d.resource}.read`
    return { ...d, requires: d.action !== 'read' && declared.some((o) => o.key === read) ? [read] : [] }
  })

  const byKey = new Map(definitions.map((d) => [d.key, d]))

  return { definitions, find: (key) => byKey.get(key) }
}
