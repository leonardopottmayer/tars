-- Tars inbox, SQLite. The same columns as Tars for .NET; times are ISO 8601 text.
-- {schema} is `main` unless the inbox lives in an attached database. Run once. Tars never deletes rows.

create table if not exists {schema}.tars_inbox_message (
    consumer      text not null,
    event_id      text not null,
    event_type    text not null,
    processed_at  text not null,
    primary key (consumer, event_id)
);

create index if not exists {schema}.ix_tars_inbox_message_processed_at on tars_inbox_message (processed_at);
