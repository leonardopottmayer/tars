import { fromBackplane, type RealtimeEnvelope, toBackplane } from './wire.js'

/**
 * How instances exchange messages. Every instance receives every message, its own included: `memoryBackplane()` for one
 * instance, `redisBackplane()` for several, or your own.
 */
export interface Backplane {
  publish(envelope: RealtimeEnvelope): Promise<void>
  subscribe(onMessage: (envelope: RealtimeEnvelope) => void): Promise<void>
}

/** The backplane of a single instance: a published message is delivered straight to this instance. */
export function memoryBackplane(): Backplane {
  const subscribers: ((envelope: RealtimeEnvelope) => void)[] = []
  return {
    publish: async (envelope) => {
      for (const s of subscribers) s(envelope)
    },
    subscribe: async (onMessage) => {
      subscribers.push(onMessage)
    },
  }
}

/** The two calls of node-redis (4 and later) a Redis backplane needs; a subscriber is its own connection (`client.duplicate()`). */
export interface RedisPubSub {
  publish(channel: string, message: string): Promise<unknown>
  subscribe(channel: string, listener: (message: string) => void): Promise<unknown>
}

/**
 * Redis pub/sub between instances (spec/realtime.md): one Redis message per published message, the JSON every Tars
 * implementation writes, so .NET and Node instances share the channel (default `tars:realtime`).
 */
export function redisBackplane(options: { publisher: Pick<RedisPubSub, 'publish'>; subscriber: Pick<RedisPubSub, 'subscribe'>; channel?: string }): Backplane {
  const { publisher, subscriber, channel = 'tars:realtime' } = options
  return {
    publish: async (envelope) => {
      await publisher.publish(channel, toBackplane(envelope))
    },
    subscribe: async (onMessage) => {
      await subscriber.subscribe(channel, (text) => onMessage(fromBackplane(text)))
    },
  }
}
