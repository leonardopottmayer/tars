import { defined, type EventFormat } from '../envelope.js'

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
