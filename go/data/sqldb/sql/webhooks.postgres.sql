-- ============================================================================
--  Tars webhooks — PostgreSQL DDL
-- ============================================================================
--  The tables behind Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore (.NET)
--  and @leonardopottmayer/tars-webhooks-sql (Node). Column names match
--  AddTarsWebhooks exactly. They live in the same database and schema
--  as the changes that publish webhooks, so a message is written in the same
--  transaction as its change.
--
--  Usage: replace {schema} with the publishing module's schema and run it once,
--  like any other migration (migris).
-- ============================================================================

create table if not exists {schema}.tars_webhook_endpoint (
    id               uuid        not null,
    owner            text        null,       -- whose endpoint this is; null when the application has one set
    url              text        not null,
    scheme           text        not null,   -- standard-webhooks | http-signatures
    event_types      text        not null,   -- space-separated; empty receives every type
    protected_secret text        not null,   -- ISecretProtector, context tars.webhooks.{id}
    key_id           text        null,       -- RFC 9421 only
    algorithm        text        null,       -- RFC 9421 only
    created_at       timestamptz not null,
    disabled_at      timestamptz null,
    failing_since    timestamptz null,
    constraint pk_tars_webhook_endpoint primary key (id)
);

create index if not exists ix_tars_webhook_endpoint_owner
    on {schema}.tars_webhook_endpoint (owner);

create table if not exists {schema}.tars_webhook_message (
    id               uuid        not null,
    endpoint_id      uuid        not null,
    webhook_id       uuid        not null,   -- the event id: webhook-id on every attempt
    event_type       text        not null,
    body             bytea       not null,   -- the exact bytes every attempt sends
    status           text        not null,   -- pending | delivered | failed
    attempts         integer     not null default 0,
    created_at       timestamptz not null,
    next_attempt_at  timestamptz null,
    delivered_at     timestamptz null,
    last_status_code integer     null,
    last_error       text        null,
    constraint pk_tars_webhook_message primary key (id),
    constraint fk_tars_webhook_message_endpoint foreign key (endpoint_id)
        references {schema}.tars_webhook_endpoint (id) on delete cascade
);

-- The same event never goes twice to one endpoint.
create unique index if not exists ux_tars_webhook_message_endpoint_webhook
    on {schema}.tars_webhook_message (endpoint_id, webhook_id);

-- The dispatcher's hot path: pending, due, oldest first.
create index if not exists ix_tars_webhook_message_due
    on {schema}.tars_webhook_message (next_attempt_at, id)
    where status = 'pending';

-- The purge: delivered messages past the retention, oldest first.
create index if not exists ix_tars_webhook_message_delivered
    on {schema}.tars_webhook_message (delivered_at)
    where status = 'delivered';
