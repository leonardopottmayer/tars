# Data: outbox and inbox

`tars-data` implements the transactional outbox and the inbox on PostgreSQL with sqlx, over the tables of
`spec/sql/outbox.postgres.sql` and `spec/sql/inbox.postgres.sql` (run them as migrations, `{schema}` replaced).

```rust
let outbox = PgOutbox::new("orders.tars_outbox_message");

// Publish in the transaction of the change: sent if and only if it commits.
let mut tx = pool.begin().await?;
sqlx::query("insert into orders.orders ...").execute(&mut *tx).await?;
outbox.publish(&mut tx, &bus, &order_placed, &OrderPlaced { id }, PublishOptions::default()).await?;
tx.commit().await?;

// Deliver it: any number of relays, each leases different rows (FOR UPDATE SKIP LOCKED).
let relay = OutboxRelay { pool, outbox, transport: rabbit, options: RelayOptions::default() };
tokio::spawn(async move { relay.run(shutdown_signal()).await });

// Process each event once per consumer.
let inbox = PgInbox::new("billing.tars_inbox_message");
bus.subscribe(&order_placed, None, move |order: OrderPlaced, event| async move {
    let mut tx = pool.begin().await?;
    if inbox.claim(&mut tx, "billing.charge-order", &event.id, &event.name).await? {
        charge(&mut tx, order).await?;
    }
    tx.commit().await?;
    Ok(())
})?;
```

- Relay defaults (.NET's and Node's): poll every 5 s (at once after a full batch), batch 100, 8 attempts with
  `2^n` s backoff capped at 5 min, then the row is dead (`status = 2`); 5 min lease; dispatched rows purged after 7 days.
- `PgOutbox::lease`, `dispatched`, `failed`, `purge` are the store operations, for a relay of your own.
- Only PostgreSQL (DECISIONS 20).

## Composition

| Build | Needs |
|---|---|
| `PgOutbox::new(table)` / `PgInbox::new(table)` | the tables |
| `OutboxRelay { pool, outbox, transport, options }` | a `PgPool` and the broker transport |
