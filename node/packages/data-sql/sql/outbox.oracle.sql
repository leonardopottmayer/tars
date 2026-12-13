-- Tars outbox, Oracle 12c+. The same columns as Tars for .NET.
-- It must live in the schema of the state changes that produce events, so a message commits with them.
-- Replace {schema} and run once, as a migration.

create table {schema}.tars_outbox_message (
    id              varchar2(36)   not null,
    event_id        varchar2(36)   not null,
    event_type      varchar2(255)  not null,
    event_version   number(10)     default 1 not null,
    payload         clob           not null,
    headers         varchar2(4000) null,
    occurred_at     timestamp with time zone not null,
    created_at      timestamp with time zone not null,
    status          number(5)      default 0 not null,   -- 0 = pending, 1 = dispatched, 2 = dead
    attempts        number(10)     default 0 not null,
    next_attempt_at timestamp with time zone null,
    processed_at    timestamp with time zone null,
    error           varchar2(4000) null,
    constraint pk_tars_outbox_message primary key (id)
);

create unique index ux_tars_outbox_message_event_id on {schema}.tars_outbox_message (event_id);
create index ix_tars_outbox_message_due on {schema}.tars_outbox_message (status, next_attempt_at, id);
