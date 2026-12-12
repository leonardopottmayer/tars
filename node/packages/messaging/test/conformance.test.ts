import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { cloudEventsFormat, type EventEnvelope, isEventName, routingKey, tarsFormat } from '../src/index.js'

describe('event names', () => {
  it.each(vectors<{ cases: { name: string; valid: boolean }[] }>('event-names').cases)('$name → $valid', ({ name, valid }) => {
    expect(isEventName(name)).toBe(valid)
  })
})

describe('routing keys', () => {
  const { cases } = vectors<{ cases: { name: string; suffix: string | null; key?: string; error?: boolean }[] }>('routing-keys')
  it.each(cases)('$name + $suffix', ({ name, suffix, key, error }) => {
    if (error) expect(() => routingKey(name, suffix)).toThrow()
    else expect(routingKey(name, suffix)).toBe(key)
  })
})

describe('envelopes', () => {
  type Case = { title: string; event: Record<string, unknown>; cloudevents: Record<string, unknown>; tars: Record<string, unknown> }
  const { cases } = vectors<{ cases: Case[] }>('event-envelopes')
  // The vector's event has nulls for members with no value; Tars leaves them out.
  const eventOf = (c: Case) => Object.fromEntries(Object.entries(c.event).filter(([, v]) => v !== null)) as unknown as EventEnvelope
  const sameInstant = (a: unknown, b: unknown) => expect(Date.parse(a as string)).toBe(Date.parse(b as string))

  it.each(cases)('tars envelope: $title', (c) => {
    const { occurredAt, ...written } = JSON.parse(tarsFormat.write(eventOf(c)))
    const { occurredAt: expected, ...rest } = c.tars
    expect(written).toEqual(rest)
    sameInstant(occurredAt, expected)
    expect(tarsFormat.read(JSON.stringify(c.tars))).toEqual(eventOf(c))
  })

  it.each(cases)('cloudevents: $title', (c) => {
    const { time, ...written } = JSON.parse(cloudEventsFormat.write(eventOf(c)))
    const { time: expected, ...rest } = c.cloudevents
    expect(written).toEqual(rest)
    sameInstant(time, expected)
    expect(cloudEventsFormat.read(JSON.stringify(c.cloudevents))).toEqual(eventOf(c))
  })
})
