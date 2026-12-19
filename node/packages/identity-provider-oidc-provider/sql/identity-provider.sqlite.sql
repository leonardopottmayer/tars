-- Tars identity provider (Node, oidc-provider), SQLite: what sqlAdapter keeps. Times are ISO 8601 text.
-- {schema} is `main` unless the table lives in an attached database. Run once, as a migration.
-- ponytail: expired rows are never read but never deleted either; delete where expires_at < now on a schedule.

create table if not exists {schema}.tars_identity_provider_entry (
    model      text not null,  -- Session, Interaction, Grant, AuthorizationCode, AccessToken, RefreshToken, Client, TarsConsent, ...
    id         text not null,
    payload    text not null,  -- the entry as JSON
    grant_id   text null,      -- revoking a grant deletes every entry it issued
    user_code  text null,      -- device flow
    uid        text null,      -- sessions
    expires_at text not null,
    primary key (model, id)
);

create index if not exists {schema}.ix_tars_identity_provider_entry_grant_id on tars_identity_provider_entry (grant_id);
create index if not exists {schema}.ix_tars_identity_provider_entry_user_code on tars_identity_provider_entry (model, user_code);
create index if not exists {schema}.ix_tars_identity_provider_entry_uid on tars_identity_provider_entry (model, uid);
