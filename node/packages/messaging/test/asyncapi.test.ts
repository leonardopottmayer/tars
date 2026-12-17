import { Parser } from '@asyncapi/parser'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { asyncApi, cloudEventsFormat, defineEvent } from '../src/index.js'

const OrderPlaced = defineEvent({ name: 'orders.order-placed', version: 2, schema: z.object({ orderId: z.string(), total: z.string() }) })
const Interaction = defineEvent<{ text: string }>({ name: 'inbound.interaction', keyed: true, format: cloudEventsFormat })

const doc = asyncApi({ info: { title: 'Orders', version: '1.0.0' }, publishes: [OrderPlaced], consumes: [Interaction] })

describe('asyncApi', () => {
  it('is a valid AsyncAPI 3.0 document', async () => {
    const { diagnostics } = await new Parser().parse(JSON.stringify(doc))
    expect(diagnostics.filter((d) => d.severity === 0)).toEqual([])
  })

  it('describes each event as it travels', () => {
    const channels = doc.channels as Record<string, { address: string; messages: Record<string, { contentType: string; payload: { properties: Record<string, unknown> } }> }>
    const placed = channels['orders.order-placed']!
    expect(placed.address).toBe('orders.order-placed')
    const message = placed.messages['orders.order-placed']!
    expect(message.contentType).toBe('application/vnd.tars.event+json')
    expect(message.payload.properties.version).toEqual({ const: 2 })
    expect(message.payload.properties.data).toMatchObject({ type: 'object', required: ['orderId', 'total'] })

    const interaction = channels['inbound.interaction']!
    expect(interaction.address).toBe('inbound.interaction.{suffix}')
    const ce = interaction.messages['inbound.interaction']!
    expect(ce.contentType).toBe('application/cloudevents+json')
    expect(ce.payload.properties.type).toEqual({ const: 'inbound.interaction' })
    expect(ce.payload.properties.data).toEqual({})

    expect(doc.operations).toEqual({
      'send.orders.order-placed': { action: 'send', channel: { $ref: '#/channels/orders.order-placed' } },
      'receive.inbound.interaction': { action: 'receive', channel: { $ref: '#/channels/inbound.interaction' } },
    })
  })
})
