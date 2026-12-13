-- Tars inbox, MySQL 8 / MariaDB 10.6+. The same columns as Tars for .NET. It must live in the consumer's
-- database. Replace {schema} (the database) and run once, as a migration. Tars never deletes rows.

create table if not exists {schema}.tars_inbox_message (
    consumer      varchar(255) not null,
    event_id      char(36)     not null,
    event_type    varchar(255) not null,
    processed_at  datetime(3)  not null,
    constraint pk_tars_inbox_message primary key (consumer, event_id),
    key ix_tars_inbox_message_processed_at (processed_at)
);
