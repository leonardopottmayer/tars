-- Tars inbox, SQL Server / Azure SQL. The same columns as Tars for .NET; times are UTC. It must live in the
-- consumer's database. Replace {schema} (dbo by default) and run once. Tars never deletes rows.

create table {schema}.tars_inbox_message (
    consumer      nvarchar(200)    not null,
    event_id      uniqueidentifier not null,
    event_type    nvarchar(255)    not null,
    processed_at  datetime2(3)     not null,
    constraint pk_tars_inbox_message primary key (consumer, event_id)
);

create index ix_tars_inbox_message_processed_at on {schema}.tars_inbox_message (processed_at);
