# Security / Identity provider — Overview

Tars as an OAuth 2.1 / OpenID Connect provider: other applications (an MCP client such as Claude, a mobile
app, a service) get tokens from the application, with the user's login and consent. The wire rules are in
[spec/identity-provider.md](../../../../spec/identity-provider.md).

---

## Packages

| Package | Level | Role |
|---|---|---|
| `Pottmayer.Tars.Security.Identity.Provider.Abstractions` | Abstractions | `ProviderClient`, the stores (`IClientStore`, `IConsentStore`, `IArtifactStore`), `IClientDirectory`, `IProviderUserService`, `IdentityProviderErrors` |
| `Pottmayer.Tars.Security.Identity.Provider` | Runtime | `IdentityProviderOptions`, the client directory, Client ID Metadata Documents, dynamic registration, interactions, in-memory stores |
| `Pottmayer.Tars.Security.Identity.Provider.AspNetCore` | ASP.NET Core | the interaction and registration endpoints, the provider's browser session |
| `Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore` | Adapter | the three stores over EF Core, in the application's database; ships `sql/identity-provider.postgres.sql` |
| `Pottmayer.Tars.Security.Identity.Provider.OpenIddict` | Adapter | the protocol engine: [OpenIddict](https://documentation.openiddict.com/) over the tars stores |

The engine does the protocol. Login and consent screens stay in the application: the provider sends the browser
to the application's pages with an `interaction` id, and the pages call the interaction endpoints.

## Registration

One call per piece. Each line says what the piece needs; nothing registers its own dependencies.

```csharp
builder.Services.AddSingleton(TimeProvider.System);   // the fetcher, registration, interactions and OpenIddict need a clock

// Options: the provider's, and the Identity ones for the JWT keys and issuer.
builder.AddTarsIdentityOptions();
builder.AddTarsIdentityProviderOptions();

// Stores. In memory for development and tests (one instance only); a database package otherwise.
builder.Services.AddTarsIdentityProviderInMemoryClientStore();    // IClientStore: registered clients
builder.Services.AddTarsIdentityProviderInMemoryConsentStore();   // IConsentStore: what each user granted each client
builder.Services.AddTarsIdentityProviderInMemoryArtifactStore();  // IArtifactStore: codes, grants, tokens, interactions
builder.Services.AddTarsIdentityInMemoryDpopReplayStore();        // IDpopReplayStore: used DPoP proof ids

// The application's users.
builder.Services.AddScoped<IProviderUserService, MyProviderUsers>();

// Clients: configured, registered, or a Client ID Metadata Document.
builder.Services.AddTarsIdentityProviderClientIdMetadataDocumentHttpClient(); // needs the options
builder.Services.AddTarsIdentityProviderClientIdMetadataDocumentFetcher();    // needs the options, the clock, the HTTP client above
builder.Services.AddTarsIdentityProviderClientDirectory();                    // needs the options, IClientStore, the fetcher
builder.Services.AddTarsIdentityProviderClientRegistration();                 // needs the options, IClientStore, the clock

// Login and consent.
builder.Services.AddTarsIdentityProviderInteractions();   // needs the options, IArtifactStore, IConsentStore, IClientDirectory, the clock

// The engine. Needs everything above plus an IHttpErrorMapper (AddTarsLocalization, AddTarsDefaultHttpErrorMapper).
builder.Services.AddTarsIdentityProviderOpenIddict();

// The provider's own browser session (single sign-on, prompt=none), next to the application's scheme.
builder.Services.AddAuthentication(/* the application's scheme */)
    .AddTarsIdentityProviderSession();

// Optional: behind a proxy that forwards the client certificate in Client-Cert (RFC 9440).
builder.Services.AddTarsIdentityProviderClientCertificateHeader();   // then app.UseCertificateForwarding()
```

```csharp
app.UseAuthentication();
app.UseAuthorization();
app.MapTarsIdentityProviderProtocolEndpoints();     // /connect/authorize, token, userinfo, verify
app.MapTarsIdentityProviderInteractionEndpoints();  // /connect/interactions/{id}; login takes the application's signed-in user
app.MapTarsIdentityProviderRegistrationEndpoint();  // /connect/register
```

`AddTarsIdentityProviderOpenIddict` is the engine's entry point: it sets up OpenIddict's core, server and
ASP.NET Core integration in one call. Its optional argument reaches OpenIddict's builder, for what tars doesn't
configure (PKI roots for `tls_client_auth`: `EnablePublicKeyInfrastructureTlsClientAuthentication`).

## Storing in the database

`Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore` replaces the three in-memory stores. Its tables
(`tars_idp_client`, `tars_idp_consent`, `tars_idp_artifact`) go in the DbContext of one tars database key:

```csharp
public sealed class AuthDb(DbContextOptions<AuthDb> options) : RelationalDbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.AddTarsIdentityProvider("auth");
}
```

```csharp
// The tars relational data pipeline: the stores need its IDataContextFactory.
builder.Services.AddTarsDataContextAccessor();
builder.Services.AddTarsDataContextFactory();
builder.Services.AddTarsRelationalConfigurationConnectionResolver();
builder.Services.AddTarsRelationalData<AuthDb>("auth", (_, d) => new DbContextOptionsBuilder<AuthDb>().UseNpgsql(d.ConnectionString).Options);

// In place of the three in-memory stores; each needs the IDataContextFactory above.
builder.Services.AddTarsIdentityProviderEntityFrameworkClientStore("auth");
builder.Services.AddTarsIdentityProviderEntityFrameworkConsentStore("auth");
builder.Services.AddTarsIdentityProviderEntityFrameworkArtifactStore("auth");
```

Each store call runs in a data context of its own and is saved before it returns, so a used code or a revoked
grant is stored even when the call happens inside a unit of work of the application that later rolls back. Using a
code or a refresh token is one `UPDATE` with the status in its `WHERE`: of two racing requests, only one wins.

The PostgreSQL DDL ships in the package (`sql/identity-provider.postgres.sql`, for migris); replace `{schema}` and
run it once. Prune expired artifacts with `IArtifactStore.PruneAsync` from a scheduled job.

## The resource the tokens are for

A service that accepts the provider's tokens (an MCP server among them) sets `ProtectedResource` in the Identity
ASP.NET Core options and maps `MapTarsProtectedResourceMetadata()`: it then publishes RFC 9728 metadata, points
to it from its `401`, accepts the resource URL as an audience and checks DPoP and certificate-bound tokens. See
[Identity configuration](../identity/configuration.md#protectedresource).

## SAML

Applications that speak only SAML 2.0 sign in through the same interactions and session: see [SAML](./saml.md).
