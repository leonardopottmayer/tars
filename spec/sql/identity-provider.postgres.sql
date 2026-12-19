-- ============================================================================
--  Tars identity provider — PostgreSQL DDL
-- ============================================================================
--  The tables behind Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore
--  (.NET) and @leonardopottmayer/tars-identity-provider-oidc-provider/sql (Node).
--  Column names match AddTarsIdentityProvider exactly. Clients and consents are
--  read by both; codes and tokens only by the engine that wrote them.
--  Expired artifacts are never read; a scheduled job deletes them
--  (IArtifactStore.PruneAsync in .NET, prune() in Node).
--
--  Usage: replace {schema} with the module's schema and run it once, like any
--  other migration (migris).
-- ============================================================================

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
    require_pushed_authorization_requests boolean     not null,
    dpop_bound_access_tokens              boolean     not null,
    first_party                           boolean     not null,
    created_at                            timestamptz null,
    constraint pk_tars_idp_client primary key (client_id)
);

create table if not exists {schema}.tars_idp_consent (
    subject    text        not null,
    client_id  text        not null,
    scopes     text        not null,   -- space-separated
    granted_at timestamptz not null,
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
    created_at   timestamptz not null,
    expires_at   timestamptz null,
    consumed_at  timestamptz null,
    payload      text        null,       -- the engine's JSON
    constraint pk_tars_idp_artifact primary key (id)
);

create index if not exists ix_tars_idp_artifact_reference_id  on {schema}.tars_idp_artifact (reference_id);
create index if not exists ix_tars_idp_artifact_user_code     on {schema}.tars_idp_artifact (user_code);
create index if not exists ix_tars_idp_artifact_uid           on {schema}.tars_idp_artifact (uid);
create index if not exists ix_tars_idp_artifact_grant_id      on {schema}.tars_idp_artifact (grant_id);
create index if not exists ix_tars_idp_artifact_subject_client on {schema}.tars_idp_artifact (subject, client_id);
create index if not exists ix_tars_idp_artifact_expires_at    on {schema}.tars_idp_artifact (expires_at);
