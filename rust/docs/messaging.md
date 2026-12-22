# Messaging

`tars-messaging` implements spec/events.md; `tars-messaging-rabbitmq` is its RabbitMQ transport.

```rust
let transport = Arc::new(RabbitMqTransport::connect(&url, "orders-api", 10).await?);
let bus = Bus::new(transport.clone(), BusOptions::new("pandora/orders"));

let placed = EventDefinition::new("orders.order-placed")?;            // broadcast, version 1
let interaction = EventDefinition::new("inbound.interaction")?.keyed();

bus.subscribe(&interaction, Some("agenda.#"), |data: Interaction, event| async move {
    handle(data, event.tenant_key).await?;
    Ok(())
})?;
bus.start().await?;

bus.publish(&placed, &OrderPlaced { id }, PublishOptions::default()).await?;
bus.publish(&interaction, &data, PublishOptions { key: Some("agenda.task_done".into()), ..Default::default() }).await?;
```

- **Names and keys**: `is_event_name`, `routing_key(name, suffix)`, `matches_topic(pattern, key)`. A keyed event is
  published with a suffix and subscribed with a pattern relative to its name; a broadcast one takes neither.
- **Formats**: `TarsFormat` (`application/vnd.tars.event+json`, the default) and `CloudEventsFormat`
  (`application/cloudevents+json`); an event can pick its own with `.format(..)`. Consumers read both, by
  `content-type`.
- **Context**: publishing stamps the current correlation id (tars-context) and tenant (tars-multitenancy); handlers run
  inside both.
- **Failures**: a handler (or a payload that doesn't deserialize) is retried `retries` times (3) with doubling backoff
  (200 ms), then the transport dead-letters the message.
- **Outbox**: `Bus::envelope` and `Bus::message` build what the outbox stores and the relay sends (tars-data).
- `MemoryTransport` delivers inside the process and keeps `published()` and `dead_letters()` for tests.

## RabbitMQ

The topology of .NET and Node: an exchange per event (`fanout` broadcast, `topic` keyed), one durable queue per service
bound to what it consumes, `{queue}.dlq` for dead letters, persistent messages with publisher confirms, `message_id` =
the event id. `ping()` is the readiness check. Kafka is not ported (DECISIONS 19).

## Composition

| Build | Needs |
|---|---|
| `RabbitMqTransport::connect(url, queue, concurrency)` | a broker |
| `Bus::new(Arc<dyn Transport>, BusOptions)` | a transport; clone the bus where you publish |
