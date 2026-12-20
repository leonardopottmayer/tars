# Data: unit of work, outbox, inbox

```go
db := &sqldb.DB{DB: sqlDB, Dialect: sqldb.Postgres} // also MySQL, SQLServer, SQLite, Oracle
outbox := sqldb.Outbox{DB: db}
bus := messaging.NewBus(messaging.Options{Transport: rabbit, Publisher: data.Outbox{Store: outbox, UnitOfWork: db}, Source: "pandora/orders"})

err := db.Run(ctx, func(ctx context.Context) error {
	if _, err := db.On(ctx).Exec(ctx, "UPDATE orders SET status = ? WHERE id = ?", "paid", id); err != nil {
		return err
	}
	return messaging.Publish(ctx, bus, OrderPaid, OrderPaidV1{ID: id}, messaging.PublishOptions{})
}) // the event is sent if and only if the update commits

relay := data.NewRelay(data.RelayOptions{Store: outbox, Transport: rabbit})
relay.Start(); defer relay.Stop()

handler := data.WithInbox(db, sqldb.Inbox{DB: db}, "billing.charge-order", chargeOrder) // once per consumer
messaging.Subscribe(bus, OrderPaid, "", handler)
```

- **Unit of work**: `db.Run(ctx, work)` opens a transaction and puts it on the context; a nested `Run` joins it.
  `db.On(ctx)` runs statements in it, with `?` placeholders rebound to the dialect's own.
- **Outbox**: `tars_outbox_message`, the table .NET and Node use (`sqldb.Schema("outbox", dialect, schema)` gives the DDL,
  a copy of `spec/sql`; `db.CreateTables` runs it for tests). The relay claims due rows with `FOR UPDATE SKIP LOCKED` (or
  the dialect's equivalent), so several instances share the work; failures back off (2ⁿ s, at most 5 min) up to 8 attempts,
  then the row is dead; dispatched rows are purged after 7 days.
- **Inbox**: `tars_inbox_message`, keyed by consumer and event id, written in the handler's transaction.
- **Drivers**: any `database/sql` driver; the tests use pgx, go-sql-driver/mysql (with `parseTime=true`), go-mssqldb,
  modernc.org/sqlite and go-ora.
- **MongoDB**: `mongodb.DB{Client, DB}` is the unit of work (a replica set is needed for transactions); `mongodb.Outbox`
  and `mongodb.Inbox` keep the same fields in collections; `Outbox.CreateIndexes` creates its indexes.
- `db.Check` / `mongodb.DB.Check` are readiness checks for `health`.
