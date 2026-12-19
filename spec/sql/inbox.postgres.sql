-- ============================================================================
--  Tars inbox — PostgreSQL DDL
-- ============================================================================
--  Creates the table behind the inbox of Pottmayer.Tars.Messaging.EntityFrameworkCore
--  (.NET) and @leonardopottmayer/tars-data-sql (Node): per consumer, the events it
--  already processed. Column names match InboxMessageConfiguration exactly.
--
--  This table MUST live in the same database/schema as the consumer's own
--  changes, so the row commits in the handler's transaction.
--
--  Usage: replace {schema} with the consuming module's schema and run once per
--  consuming database. If you renamed the table via AddTarsInbox(table: "..."),
--  rename it here to match.
--
--  Rows are never deleted by Tars. Purge them with a scheduled job once they are
--  older than the longest redelivery window you expect (a retry, a dead-letter
--  replay), e.g.:
--    delete from {schema}.tars_inbox_message where processed_at < now() - interval '30 days';
-- ============================================================================

create table if not exists {schema}.tars_inbox_message (
    consumer      text        not null,   -- the handler, by default its type's full name
    event_id      uuid        not null,
    event_type    text        not null,
    processed_at  timestamptz not null,
    constraint pk_tars_inbox_message primary key (consumer, event_id)
);

create index if not exists ix_tars_inbox_message_processed_at
    on {schema}.tars_inbox_message (processed_at);
