# Events (v1, draft)

How an integration event is named, routed and put on the wire, so a service in any language can publish an event that another service, in any language, consumes. Values inside an event follow the [JSON](json.md) contract.

## Event name

The name is the event's identity on the broker. It is chosen by hand and never derived from a class name or namespace, so moving or renaming code never moves the event.

- Two or more segments separated by `.`; the first is the area (module or service) that owns the event: `channels.user-channel-disabled`, `integrations.external-account-revoked`.
- Each segment is lowercase letters and digits, words joined by `-`: matches `[a-z0-9]+(-[a-z0-9]+)*`.
- No `*`, `#` or spaces anywhere.

Vectors: [`conformance/event-names.json`](conformance/event-names.json).

## Version

Every event has an integer version, starting at `1`. A change that breaks the payload (a field removed, renamed or retyped) is a new version; adding an optional field is not. The version travels with the event (see the wire formats) and is **not** part of the name, so consumers of all versions share one route.

## Identity and time

Every event carries:

- an **event id**: a UUID generated once, when the fact happens.
- an **occurred-at** time: when the fact happened, not when it was sent.

## Delivery and deduplication

Delivery is **at-least-once**: a consumer may receive the same event more than once (a retry, a redelivery after a crash, the outbox relay sending again). Implementations provide an **inbox**: per consumer, the ids of the events already processed, recorded in the same transaction as the consumer's own changes, so a repeated event is acknowledged and skipped. At-least-once delivery plus the inbox gives effectively-once processing.

## Routing

An event is either **broadcast** (whoever cares subscribes) or **keyed** (the event says who it is for).

- A broadcast event is published with the routing key equal to its name.
- A keyed event is published with the routing key `{name}.{suffix}`, the suffix trimmed of leading and trailing dots. The suffix can't be empty and can't contain `*` or `#`: wildcards belong only in subscriptions.
- A subscription is a pattern relative to the name, matched with AMQP topic rules: `*` matches exactly one segment, `#` matches zero or more.
- A broker that can't filter by key (Kafka) supports broadcast only, and must refuse a keyed subscription at startup instead of filtering on the consumer side.

Vectors: [`conformance/routing-keys.json`](conformance/routing-keys.json).

## Wire formats

What goes on the broker is chosen in the application's infrastructure, not in the event declaration: the same event class can travel in any format.

| Format | `content-type` | Use it for |
|---|---|---|
| **CloudEvents 1.0**, structured mode | `application/cloudevents+json` | the default; talking to anything outside Tars |
| **Tars envelope** | `application/vnd.tars.event+json` | when something specific is needed that CloudEvents doesn't model; Tars owns this format and can extend it |
| **MassTransit envelope** | `application/vnd.masstransit+json` | compatibility with services that use MassTransit directly |

- The application sets a **default format**, and can override it **per event**.
- A consumer picks the reader by `content-type` (the AMQP property, or the `content-type` header on Kafka), and accepts every format the application enables. So changing a producer's format never needs a coordinated deploy: enable the new format on the consumers, then switch the producer.
- An application can register a format of its own; the three above are the ones Tars ships.

Every format carries the same information:

| Information | CloudEvents | Tars envelope | MassTransit envelope |
|---|---|---|---|
| event id | `id` | `id` | `messageId` |
| event name | `type` | `name` | the destination (exchange or topic) |
| version | `eventversion` (extension) | `version` | header `tars-event-version` |
| occurred-at | `time` | `occurredAt` | `sentTime` |
| publisher | `source` (`{application}/{area}`) | `source` | `sourceAddress` |
| correlation id | `correlationid` (extension) | `correlationId` | `correlationId` |
| tenant | `tenantkey` (extension) | `tenantKey` | header `tars-tenant-key` |
| routing key | `routingkey` (extension) | `routingKey` | header `tars-routing-key` |
| other headers | further extensions | `headers` (object of strings) | `headers` |
| payload | `data` | `data` | `message` |

The id and occurred-at live in the envelope, not in the payload.

### CloudEvents

```json
{
  "specversion": "1.0",
  "id": "0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e",
  "type": "orders.order-placed",
  "source": "pandora/orders",
  "time": "2026-12-11T18:30:00Z",
  "datacontenttype": "application/json",
  "eventversion": 1,
  "correlationid": "4bf92f3577b34da6a3ce929d0e0e4736",
  "routingkey": "orders.order-placed",
  "data": { "orderId": "6f1c2d3e-4b5a-7c6d-8e9f-0a1b2c3d4e5f", "total": "149.90" }
}
```

Extension names follow CloudEvents rules: lowercase letters and digits only. Extensions with no value are omitted. Other headers become extensions of the same name, so in this format a header whose name isn't a valid extension name is refused at publish time.

### Tars envelope

```json
{
  "id": "0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e",
  "name": "orders.order-placed",
  "version": 1,
  "occurredAt": "2026-12-11T18:30:00Z",
  "source": "pandora/orders",
  "correlationId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "routingKey": "orders.order-placed",
  "headers": {},
  "data": { "orderId": "6f1c2d3e-4b5a-7c6d-8e9f-0a1b2c3d4e5f", "total": "149.90" }
}
```

Members with no value are omitted. It mirrors the outbox table (`event_id`, `event_type`, `event_version`, `payload`, `headers`), so the relay can send a row without reshaping it.

### MassTransit envelope

The format MassTransit's JSON serializer writes. Its `messageType` holds .NET type URNs (`urn:message:Namespace:Type`), which mean nothing outside .NET, so Tars identifies the event by the destination instead; a producer in another language that must be read by plain MassTransit consumers configures the URN per event. Implementations outside .NET support this format only when they need to talk to MassTransit services.

Vectors: [`conformance/event-envelopes.json`](conformance/event-envelopes.json) (CloudEvents and Tars envelope).
