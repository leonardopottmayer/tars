import 'reflect-metadata'
import { Scope } from '@nestjs/common'
import { createContainer } from 'awilix'
import { expect, it } from 'vitest'
import { registerDescriptors } from '../src/awilix.js'
import { scoped, singleton, token, transient } from '../src/index.js'
import { toProviders } from '../src/nest.js'

const Prefix = token<string>('prefix')
const Greeter = token<{ greet(name: string): string }>('greeter')
const Counter = token<{ n: number }>('counter')

const descriptors = [
  singleton(Prefix, () => 'Hello'),
  scoped(Greeter, (prefix: string) => ({ greet: (name: string) => `${prefix}, ${name}` }), [Prefix]),
  transient(Counter, () => ({ n: 0 })),
]

it('awilix: resolves dependencies with each lifetime, and a later registration overrides', () => {
  const container = registerDescriptors(createContainer({ strict: true }), descriptors)
  const scope = container.createScope()
  expect(scope.resolve<{ greet(n: string): string }>('greeter').greet('Ana')).toBe('Hello, Ana')
  expect(scope.resolve('greeter')).toBe(scope.resolve('greeter'))
  expect(container.createScope().resolve('greeter')).not.toBe(scope.resolve('greeter'))
  expect(scope.resolve('counter')).not.toBe(scope.resolve('counter'))

  // Overrides go in while the app is assembled, before anything resolves (Awilix keeps a resolved singleton).
  const app = registerDescriptors(registerDescriptors(createContainer(), descriptors), [singleton(Prefix, () => 'Hi')])
  expect(app.createScope().resolve<{ greet(n: string): string }>('greeter').greet('Ana')).toBe('Hi, Ana')
})

it('nest: maps tokens, dependencies and lifetimes to providers', () => {
  const [prefix, greeter, counter] = toProviders(descriptors)
  expect(prefix).toMatchObject({ provide: Prefix.key, inject: [], scope: Scope.DEFAULT })
  expect(greeter).toMatchObject({ provide: Greeter.key, inject: [Prefix.key], scope: Scope.REQUEST })
  expect(counter).toMatchObject({ provide: Counter.key, scope: Scope.TRANSIENT })
})
