-- Tars webhooks, SQLite. The same columns as Tars for .NET; times are ISO 8601 text, ids text.
-- {schema} is `main` unless the tables live in an attached database. Run once, as a migration.

create table if not exists {schema}.tars_webhook_endpoint (
    id               text    not null primary key,
    owner            text    null,       -- whose endpoint this is; null when the application has one set
    url              text    not null,
    scheme           text    not null,   -- standard-webhooks | http-signatures
    event_types      text    not null,   -- space-separated; empty receives every type
    protected_secret text    not null,   -- SecretProtector, context tars.webhooks.{id}
    key_id           text    null,       -- RFC 9421 only
    algorithm        text    null,       -- RFC 9421 only
    created_at       text    not null,
    disabled_at      text    null,
    failing_since    text    null
);

create index if not exists {schema}.ix_tars_webhook_endpoint_owner on tars_webhook_endpoint (owner);

create table if not exists {schema}.tars_webhook_message (
    id               text    not null primary key,
    endpoint_id      text    not null references tars_webhook_endpoint (id) on delete cascade,
    webhook_id       text    not null,   -- the event id: webhook-id on every attempt
    event_type       text    not null,
    body             blob    not null,   -- the exact bytes every attempt sends
    status           text    not null,   -- pending | delivered | failed
    attempts         integer not null default 0,
    created_at       text    not null,
    next_attempt_at  text    null,
    delivered_at     text    null,
    last_status_code integer null,
    last_error       text    null
);

-- The same event never goes twice to one endpoint.
create unique index if not exists {schema}.ux_tars_webhook_message_endpoint_webhook on tars_webhook_message (endpoint_id, webhook_id);

-- The dispatcher's hot path: pending, due, oldest first.
create index if not exists {schema}.ix_tars_webhook_message_due on tars_webhook_message (next_attempt_at, id) where status = 'pending';

-- The purge: delivered messages past the retention, oldest first.
create index if not exists {schema}.ix_tars_webhook_message_delivered on tars_webhook_message (delivered_at) where status = 'delivered';
