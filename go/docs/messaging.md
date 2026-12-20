# Messaging

```go
var OrderPlaced = messaging.MustEvent[OrderPlacedV1](messaging.Definition{Name: "orders.order-placed", Version: 1})
var Interaction = messaging.MustEvent[Interaction](messaging.Definition{Name: "inbound.interaction", Keyed: true})

transport, _ := rabbitmq.New(rabbitmq.Options{URL: "amqp://guest:guest@localhost:5672", Queue: "orders-api"})
bus := messaging.NewBus(messaging.Options{Transport: transport, Source: "pandora/orders"})

messaging.Subscribe(bus, OrderPlaced, "", func(ctx context.Context, e OrderPlacedV1, env messaging.Envelope) error { ... })
messaging.Subscribe(bus, Interaction, "agenda.#", handleAgenda) // keyed: a pattern relative to the name
bus.Start(ctx)

messaging.Publish(ctx, bus, OrderPlaced, OrderPlacedV1{...}, messaging.PublishOptions{})
messaging.Publish(ctx, bus, Interaction, msg, messaging.PublishOptions{Key: messaging.Key("agenda.task_done")})
```

- Names and versions follow spec/events.md; an invalid name fails at declaration.
- Formats: `TarsFormat` (default, `application/vnd.tars.event+json`) and `CloudEventsFormat`; per bus (`Format`) or per
  event (`Definition.Format`). Consumers read every format in `Formats` by `content-type`.
- Each handler runs with the event's correlation id (`requestcontext`) and tenant (`multitenancy`); the publisher puts
  the current ones on the event.
- A failing handler is retried (`Retries`, default 3, with doubling `RetryDelay`), then the message is dead-lettered by
  the transport. A payload type with `Validate() error` is validated before the handler runs.
- `messaging.AsyncAPI(...)` builds the AsyncAPI 3.0 document; `Definition.Schema` adds the payload's JSON Schema.
- `Options.Publisher` sends publications to an outbox instead of the broker (see [data](data.md)).

| Transport | Topology |
|---|---|
| `MemoryTransport` | in process; failures land in `DeadLetters` |
| `rabbitmq` | an exchange per event (`fanout` broadcast, `topic` keyed), one durable queue per service, `{queue}.dlq`, publisher confirms; `Check` for health |
| `kafka` | a topic per event, a consumer group per service, `content-type` header, `{group}.dlq` with `tars-dead-letter-topic`; keyed events are refused; `Check` for health |

The MassTransit envelope is not implemented in Go (decision 15).
