-- Tars outbox, SQLite. The same columns as Tars for .NET; times are ISO 8601 text.
-- {schema} is `main` unless the outbox lives in an attached database. Run once, as a migration.

create table if not exists {schema}.tars_outbox_message (
    id              text    not null primary key,
    event_id        text    not null,
    event_type      text    not null,
    event_version   integer not null default 1,
    payload         text    not null,
    headers         text    null,
    occurred_at     text    not null,
    created_at      text    not null,
    status          integer not null default 0,   -- 0 = pending, 1 = dispatched, 2 = dead
    attempts        integer not null default 0,
    next_attempt_at text    null,
    processed_at    text    null,
    error           text    null
);

create unique index if not exists {schema}.ux_tars_outbox_message_event_id on tars_outbox_message (event_id);
create index if not exists {schema}.ix_tars_outbox_message_due on tars_outbox_message (next_attempt_at, id) where status = 0;
