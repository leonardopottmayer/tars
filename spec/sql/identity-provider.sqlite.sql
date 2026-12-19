-- Tars identity provider, SQLite: the tables of identity-provider.postgres.sql (shared with Tars for .NET) with
-- SQLite types: times are ISO 8601 text, booleans 0/1. {schema} is `main` unless the tables live in an attached database.
-- Run once, as a migration.
-- ponytail: expired artifacts are never read but never deleted; delete where expires_at < now on a schedule.

create table if not exists {schema}.tars_idp_client (
    client_id                             text        not null,
    source                                text        not null,   -- Registered (configured and metadata-document clients are not stored)
    client_secret_hash                    text        null,       -- ClientSecretHashes; never the secret
    token_endpoint_auth_method            text        not null,
    client_name                           text        null,
    client_uri                            text        null,
    logo_uri                              text        null,
    redirect_uris                         text        not null,   -- space-separated
    grant_types                           text        not null,   -- space-separated
    scopes                                text        not null,   -- space-separated; empty: any known scope
    jwks                                  text        null,
    jwks_uri                              text        null,
    tls_client_auth_subject_dn            text        null,
    require_pushed_authorization_requests integer     not null,
    dpop_bound_access_tokens              integer     not null,
    first_party                           integer     not null,
    created_at                            text        null,
    constraint pk_tars_idp_client primary key (client_id)
);

create table if not exists {schema}.tars_idp_consent (
    subject    text        not null,
    client_id  text        not null,
    scopes     text        not null,   -- space-separated
    granted_at text        not null,
    constraint pk_tars_idp_consent primary key (subject, client_id)
);

create table if not exists {schema}.tars_idp_artifact (
    id           text        not null,
    kind         text        not null,   -- grant | authorization_code | refresh_token | device_code | interaction | ...
    grant_id     text        null,
    client_id    text        null,
    subject      text        null,
    status       text        not null,   -- valid | redeemed | revoked | inactive
    reference_id text        null,
    user_code    text        null,
    uid          text        null,
    created_at   text        not null,
    expires_at   text        null,
    consumed_at  text        null,
    payload      text        null,       -- the engine's JSON
    constraint pk_tars_idp_artifact primary key (id)
);

create index if not exists {schema}.ix_tars_idp_artifact_reference_id on tars_idp_artifact (reference_id);
create index if not exists {schema}.ix_tars_idp_artifact_user_code on tars_idp_artifact (user_code);
create index if not exists {schema}.ix_tars_idp_artifact_uid on tars_idp_artifact (uid);
create index if not exists {schema}.ix_tars_idp_artifact_grant_id on tars_idp_artifact (grant_id);
create index if not exists {schema}.ix_tars_idp_artifact_subject_client on tars_idp_artifact (subject, client_id);
create index if not exists {schema}.ix_tars_idp_artifact_expires_at on tars_idp_artifact (expires_at);
