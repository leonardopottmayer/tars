-- Tars inbox, Oracle 12c+. The same columns as Tars for .NET. It must live in the consumer's schema.
-- Replace {schema} and run once, as a migration. Tars never deletes rows.

create table {schema}.tars_inbox_message (
    consumer      varchar2(255) not null,
    event_id      varchar2(36)  not null,
    event_type    varchar2(255) not null,
    processed_at  timestamp with time zone not null,
    constraint pk_tars_inbox_message primary key (consumer, event_id)
);

create index ix_tars_inbox_message_processed_at on {schema}.tars_inbox_message (processed_at);
