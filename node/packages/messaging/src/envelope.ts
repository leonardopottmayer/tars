/** An event as Tars knows it, whatever the wire format (spec/events.md). */
export interface EventEnvelope<T = unknown> {
  readonly id: string
  readonly name: string
  readonly version: number
  /** RFC 3339, when the fact happened. */
  readonly occurredAt: string
  /** `{application}/{area}`. */
  readonly source: string
  readonly correlationId?: string
  readonly tenantKey?: string
  readonly routingKey: string
  readonly headers: Readonly<Record<string, string>>
  readonly data: T
}

/** How an event is written to and read from the broker. A consumer picks the format by `content-type`. */
export interface EventFormat {
  readonly contentType: string
  write(event: EventEnvelope): string
  read(body: string): EventEnvelope
}

/** The object without its undefined and null members. */
export const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null)) as T
