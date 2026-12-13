-- Tars outbox, SQL Server / Azure SQL. The same columns as Tars for .NET; times are UTC.
-- It must live in the database of the state changes that produce events, so a message commits with them.
-- Replace {schema} (dbo by default) and run once, as a migration.

create table {schema}.tars_outbox_message (
    id              uniqueidentifier not null,
    event_id        uniqueidentifier not null,
    event_type      nvarchar(255)    not null,
    event_version   int              not null default 1,
    payload         nvarchar(max)    not null,
    headers         nvarchar(max)    null,
    occurred_at     datetime2(3)     not null,
    created_at      datetime2(3)     not null,
    status          smallint         not null default 0,   -- 0 = pending, 1 = dispatched, 2 = dead
    attempts        int              not null default 0,
    next_attempt_at datetime2(3)     null,
    processed_at    datetime2(3)     null,
    error           nvarchar(max)    null,
    constraint pk_tars_outbox_message primary key nonclustered (id)
);

create unique index ux_tars_outbox_message_event_id on {schema}.tars_outbox_message (event_id);
create index ix_tars_outbox_message_due on {schema}.tars_outbox_message (next_attempt_at, id) where status = 0;
