# Data: outbox and inbox

`tars-data` is the transactional outbox and inbox, database-free: the `OutboxStore` port and the `OutboxRelay` that
delivers the outbox to the broker. Each database is an adapter over the tables of `spec/sql` (run them as migrations,
`{schema}` replaced), so a relay in any language can drain an outbox another wrote.

| Adapter | Writes on | Lease |
|---|---|---|
| `tars-data-postgres`: `PgOutbox`, `PgInbox` | `&mut PgConnection` | `UPDATE ... FOR UPDATE SKIP LOCKED ... RETURNING` |
| `tars-data-mysql`: `MySqlOutbox`, `MySqlInbox` (MySQL 8, MariaDB 10.6+) | `&mut MySqlConnection` | a transaction: `SELECT ... FOR UPDATE SKIP LOCKED`, then `UPDATE` |
| `tars-data-sqlite`: `SqliteOutbox`, `SqliteInbox` | `&mut SqliteConnection` | one `UPDATE ... RETURNING` (one writer at a time) |
| `tars-data-mongodb`: `MongoOutbox`, `MongoInbox` | `&mut ClientSession` (replica set) | `findOneAndUpdate` per document |

```rust
let outbox = PgOutbox::new(pool.clone()).table("orders.tars_outbox_message");

// Publish in the transaction of the change: sent if and only if it commits.
let mut tx = pool.begin().await?;
sqlx::query("insert into orders.orders ...").execute(&mut *tx).await?;
outbox.publish(&mut tx, &bus, &order_placed, &OrderPlaced { id }, PublishOptions::default()).await?;
tx.commit().await?;

// Deliver it: any number of relays, each leases different rows.
let relay = OutboxRelay { store: Arc::new(outbox), transport: rabbit, options: RelayOptions::default() };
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
- SQLite stores times as RFC 3339 text with milliseconds (`spec/sql/*.sqlite.sql`). MongoDB uses the column names as
  field names; run `create_outbox_indexes` once, and create the inbox collection before a transaction writes to it.
- Another database is one `impl OutboxStore` plus its `add` and `claim`; `OutboxRow::leased`, `OutboxHeaders` and
  `outgoing` are the helpers the adapters share.

## Composition

| Build | Needs |
|---|---|
| `PgOutbox::new(pool)` / `MySqlOutbox::new(pool)` / `SqliteOutbox::new(pool)`, `.table(name)` | the pool the relay leases with |
| `MongoOutbox::new(&db)` / `MongoInbox::new(&db)` | the database |
| `PgInbox` / `MySqlInbox` / `SqliteInbox` `::new(table)` | the table |
| `OutboxRelay { store, transport, options }` | an `OutboxStore` and the broker transport |
