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

const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null)) as T

/** The Tars envelope: the default format, mirroring the outbox row. */
export const tarsFormat: EventFormat = {
  contentType: 'application/vnd.tars.event+json',
  write: (e) =>
    JSON.stringify(
      defined({
        id: e.id,
        name: e.name,
        version: e.version,
        occurredAt: e.occurredAt,
        source: e.source,
        correlationId: e.correlationId,
        tenantKey: e.tenantKey,
        routingKey: e.routingKey,
        headers: e.headers,
        data: e.data,
      }),
    ),
  read: (body) => {
    const e = JSON.parse(body) as EventEnvelope
    return defined({ ...e, headers: e.headers ?? {} })
  },
}

const CLOUD_EVENTS_MEMBERS = new Set([
  'specversion',
  'id',
  'type',
  'source',
  'time',
  'datacontenttype',
  'eventversion',
  'correlationid',
  'tenantkey',
  'routingkey',
  'data',
])

/** CloudEvents 1.0, structured mode, for anything outside Tars that speaks CloudEvents. */
export const cloudEventsFormat: EventFormat = {
  contentType: 'application/cloudevents+json',
  write: (e) => {
    for (const name of Object.keys(e.headers))
      if (!/^[a-z0-9]+$/.test(name) || CLOUD_EVENTS_MEMBERS.has(name))
        throw new Error(`The header "${name}" can't be a CloudEvents extension (lowercase letters and digits, not a reserved name).`)
    return JSON.stringify(
      defined({
        specversion: '1.0',
        id: e.id,
        type: e.name,
        source: e.source,
        time: e.occurredAt,
        datacontenttype: 'application/json',
        eventversion: e.version,
        correlationid: e.correlationId,
        tenantkey: e.tenantKey,
        routingkey: e.routingKey,
        ...e.headers,
        data: e.data,
      }),
    )
  },
  read: (body) => {
    const c = JSON.parse(body) as Record<string, unknown>
    const headers = Object.fromEntries(Object.entries(c).filter(([k]) => !CLOUD_EVENTS_MEMBERS.has(k)).map(([k, v]) => [k, String(v)]))
    return defined({
      id: c.id as string,
      name: c.type as string,
      version: (c.eventversion as number | undefined) ?? 1,
      occurredAt: c.time as string,
      source: c.source as string,
      correlationId: c.correlationid as string | undefined,
      tenantKey: c.tenantkey as string | undefined,
      routingKey: (c.routingkey as string | undefined) ?? (c.type as string),
      headers,
      data: c.data,
    })
  },
}
