# Inbox

Delivery is **at-least-once** ([spec](../../../spec/events.md#delivery-and-deduplication)). A consumer
can receive the same event again: a broker retry, a redelivery after a crash, the outbox relay sending
again after one handler of several failed. The inbox turns that into **effectively-once processing**.
For each consumer it records the ids of the events already processed, in the same transaction as the
consumer's own changes. A repeated event is acknowledged and skipped.

It lives in `Pottmayer.Tars.Messaging.EntityFrameworkCore`, next to the outbox, and works for every
transport: the in-process outbox relay, RabbitMQ and Kafka. It wraps the handlers, not the transport.

## How it works

`AddTarsInbox(assembly, databaseKey)` wraps each `IIntegrationEventHandler<T>` registered from that
assembly in an `InboxIntegrationEventHandler<T>`. For every event, the wrapper:

1. opens a unit of work on `databaseKey`;
2. checks the inbox for the pair (consumer, event id), and returns if it is there;
3. stages the inbox row and runs the handler;
4. commits.

A unit of work the handler opens on the **same database key** joins this one, because the data layer
hands nested code a borrowed context. So the inbox row and the handler's changes go out in one
`SaveChanges`. If the handler throws, nothing is written: the event is processed again on
redelivery.

Each handler is its own consumer, named after its type's full name. When one of two handlers fails,
the retry skips the one that already succeeded and reruns only the other.

Two deliveries racing past the check cannot both commit: the primary key (`consumer`, `event_id`)
rejects the second, its transaction fails, and the transport retries it into a skip.

## Setup

```csharp
services.AddSingleton(TimeProvider.System);   // the inbox stamps when a handler processed an event

// The handlers first: the inbox wraps what is already registered.
services.AddTarsIntegrationEventHandlers(typeof(AgendaModule).Assembly);

services.AddTarsInboxStore();
services.AddTarsInbox(typeof(AgendaModule).Assembly, databaseKey: "agenda");
```

```csharp
// On the DbContext of that database key.
protected override void OnModelCreating(ModelBuilder modelBuilder)
{
    base.OnModelCreating(modelBuilder);
    modelBuilder.AddTarsInbox(schema: "agenda");
}
```

The table DDL ships in the package as `sql/inbox.postgres.sql`.

`AddTarsInbox` fails when it finds no handler from the assembly, which usually means it ran before the
handlers were registered. With a broker provider, which registers the handlers itself, call it after
the provider.

## Limits

- **One database per assembly.** The atomicity holds only when the handler writes to the same
  `databaseKey` the inbox uses. A handler that writes to another database commits that work on its own;
  a redelivery is then skipped even if that other commit failed. Split such handlers into an assembly
  with its own `AddTarsInbox` call, or make them idempotent by hand.
- **Side effects outside the database** (an email, an HTTP call) are not rolled back. If the commit
  fails after the email went out, the retry sends it again. Put such effects behind the outbox, or make
  them idempotent on `EventId`.
- **Renaming a handler class** renames the consumer, so events still inside the redelivery window would
  run again under the new name.
- **No purge.** Tars never deletes inbox rows. Schedule a delete of rows older than your longest
  redelivery window (the SQL file has the statement).
- **EF Core only.** MongoDB has no inbox yet.
