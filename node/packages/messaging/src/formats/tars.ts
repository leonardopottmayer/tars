import { defined, type EventEnvelope, type EventFormat } from '../envelope.js'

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
