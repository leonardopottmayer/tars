-- Tars inbox, PostgreSQL. The same table as Tars for .NET. It must live in the consumer's database, so the
-- record commits with the handler's changes. Replace {schema} and run once, as a migration.
-- Tars never deletes rows: purge them on a schedule, past the longest redelivery you expect.

create table if not exists {schema}.tars_inbox_message (
    consumer      text        not null,
    event_id      uuid        not null,
    event_type    text        not null,
    processed_at  timestamptz not null,
    constraint pk_tars_inbox_message primary key (consumer, event_id)
);

create index if not exists ix_tars_inbox_message_processed_at on {schema}.tars_inbox_message (processed_at);
