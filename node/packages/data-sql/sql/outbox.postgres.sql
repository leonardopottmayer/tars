-- Tars outbox, PostgreSQL. The same table as Tars for .NET (Pottmayer.Tars.Messaging.EntityFrameworkCore).
-- It must live in the database of the state changes that produce events, so a message commits with them.
-- Replace {schema} and run once, as a migration (migris or any other tool).

create table if not exists {schema}.tars_outbox_message (
    id              uuid        not null,
    event_id        uuid        not null,
    event_type      text        not null,
    event_version   integer     not null default 1,
    payload         text        not null,   -- the message as sent (JSON)
    headers         text        null,       -- JSON: content type, routing key
    occurred_at     timestamptz not null,
    created_at      timestamptz not null,
    status          smallint    not null default 0,   -- 0 = pending, 1 = dispatched, 2 = dead
    attempts        integer     not null default 0,
    next_attempt_at timestamptz null,
    processed_at    timestamptz null,
    error           text        null,
    constraint pk_tars_outbox_message primary key (id)
);

create unique index if not exists ux_tars_outbox_message_event_id on {schema}.tars_outbox_message (event_id);
create index if not exists ix_tars_outbox_message_due on {schema}.tars_outbox_message (next_attempt_at, id) where status = 0;
