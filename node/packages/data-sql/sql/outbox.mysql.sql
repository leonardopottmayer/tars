-- Tars outbox, MySQL 8 / MariaDB 10.6+. The same columns as Tars for .NET.
-- It must live in the database of the state changes that produce events, so a message commits with them.
-- Replace {schema} (the database) and run once, as a migration.

create table if not exists {schema}.tars_outbox_message (
    id              char(36)     not null,
    event_id        char(36)     not null,
    event_type      varchar(255) not null,
    event_version   int          not null default 1,
    payload         longtext     not null,
    headers         text         null,
    occurred_at     datetime(3)  not null,
    created_at      datetime(3)  not null,
    status          smallint     not null default 0,   -- 0 = pending, 1 = dispatched, 2 = dead
    attempts        int          not null default 0,
    next_attempt_at datetime(3)  null,
    processed_at    datetime(3)  null,
    error           text         null,
    constraint pk_tars_outbox_message primary key (id),
    unique key ux_tars_outbox_message_event_id (event_id),
    key ix_tars_outbox_message_due (status, next_attempt_at, id)
);
