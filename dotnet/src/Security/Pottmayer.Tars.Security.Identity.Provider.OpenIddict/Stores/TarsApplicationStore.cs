using System.Collections.Immutable;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using OpenIddict.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Stores;

/// <summary>
/// OpenIddict's applications, read from the tars <see cref="IClientDirectory"/> (configured clients, metadata documents,
/// registered clients). Read-only: clients are registered through <c>/connect/register</c> or configuration.
/// </summary>
public sealed class TarsApplicationStore(IClientDirectory directory, IClientStore store, IOptions<IdentityProviderOptions> options)
    : IOpenIddictApplicationStore<ProviderClient>
{
    public ValueTask<ProviderClient?> FindByClientIdAsync(string identifier, CancellationToken cancellationToken)
        => new(directory.FindAsync(identifier, cancellationToken));

    public ValueTask<ProviderClient?> FindByIdAsync(string identifier, CancellationToken cancellationToken)
        => FindByClientIdAsync(identifier, cancellationToken);

    public ValueTask<string?> GetIdAsync(ProviderClient application, CancellationToken cancellationToken) => new(application.ClientId);

    public ValueTask<string?> GetClientIdAsync(ProviderClient application, CancellationToken cancellationToken) => new(application.ClientId);

    public ValueTask<string?> GetClientSecretAsync(ProviderClient application, CancellationToken cancellationToken) => new(application.ClientSecretHash);

    public ValueTask<string?> GetClientTypeAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(application.IsConfidential ? ClientTypes.Confidential : ClientTypes.Public);

    public ValueTask<string?> GetApplicationTypeAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(ApplicationTypes.Web);

    /// <summary>Consent is the tars interaction's job, so OpenIddict never asks for it.</summary>
    public ValueTask<string?> GetConsentTypeAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(ConsentTypes.External);

    public ValueTask<string?> GetDisplayNameAsync(ProviderClient application, CancellationToken cancellationToken) => new(application.ClientName);

    public ValueTask<ImmutableDictionary<CultureInfo, string>> GetDisplayNamesAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(ImmutableDictionary<CultureInfo, string>.Empty);

    public ValueTask<JsonWebKeySet?> GetJsonWebKeySetAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(application.Jwks is null ? null : new JsonWebKeySet(application.Jwks));

    public ValueTask<ImmutableArray<string>> GetPermissionsAsync(ProviderClient application, CancellationToken cancellationToken)
    {
        var features = options.Value.Features;
        var permissions = ImmutableArray.CreateBuilder<string>();
        permissions.Add(Permissions.Endpoints.Token);
        if (features.Revocation) permissions.Add(Permissions.Endpoints.Revocation);
        if (features.Introspection && application.IsConfidential) permissions.Add(Permissions.Endpoints.Introspection);

        foreach (var grant in application.GrantTypes)
        {
            permissions.Add(Permissions.Prefixes.GrantType + grant);
            switch (grant)
            {
                case Abstractions.GrantTypes.AuthorizationCode:
                    permissions.Add(Permissions.Endpoints.Authorization);
                    permissions.Add(Permissions.ResponseTypes.Code);
                    if (features.PushedAuthorizationRequests) permissions.Add(Permissions.Endpoints.PushedAuthorization);
                    break;
                case Abstractions.GrantTypes.DeviceCode:
                    permissions.Add(Permissions.Endpoints.DeviceAuthorization);
                    break;
            }
        }
        return new(permissions.ToImmutable());
    }

    public ValueTask<ImmutableArray<string>> GetRequirementsAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(application.RequirePushedAuthorizationRequests
            ? [Requirements.Features.ProofKeyForCodeExchange, Requirements.Features.PushedAuthorizationRequests]
            : [Requirements.Features.ProofKeyForCodeExchange]);

    public ValueTask<ImmutableArray<string>> GetRedirectUrisAsync(ProviderClient application, CancellationToken cancellationToken)
        => new([.. application.RedirectUris]);

    public ValueTask<ImmutableArray<string>> GetPostLogoutRedirectUrisAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(ImmutableArray<string>.Empty);

    public ValueTask<ImmutableDictionary<string, string>> GetSettingsAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(ImmutableDictionary<string, string>.Empty);

    public ValueTask<ImmutableDictionary<string, JsonElement>> GetPropertiesAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(ImmutableDictionary<string, JsonElement>.Empty);

    public async IAsyncEnumerable<ProviderClient> FindByRedirectUriAsync(string uri, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await Task.CompletedTask;
        yield break;
    }

    public async IAsyncEnumerable<ProviderClient> FindByPostLogoutRedirectUriAsync(string uri, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await Task.CompletedTask;
        yield break;
    }

    public ValueTask DeleteAsync(ProviderClient application, CancellationToken cancellationToken)
        => new(store.DeleteAsync(application.ClientId, cancellationToken));

    // Clients are created by the registration endpoint or configuration, never through OpenIddict's manager.
    public ValueTask<ProviderClient> InstantiateAsync(CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask CreateAsync(ProviderClient application, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask UpdateAsync(ProviderClient application, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetApplicationTypeAsync(ProviderClient application, string? type, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetClientIdAsync(ProviderClient application, string? identifier, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetClientSecretAsync(ProviderClient application, string? secret, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetClientTypeAsync(ProviderClient application, string? type, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetConsentTypeAsync(ProviderClient application, string? type, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetDisplayNameAsync(ProviderClient application, string? name, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetDisplayNamesAsync(ProviderClient application, ImmutableDictionary<CultureInfo, string> names, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetJsonWebKeySetAsync(ProviderClient application, JsonWebKeySet? set, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetPermissionsAsync(ProviderClient application, ImmutableArray<string> permissions, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetPostLogoutRedirectUrisAsync(ProviderClient application, ImmutableArray<string> uris, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetPropertiesAsync(ProviderClient application, ImmutableDictionary<string, JsonElement> properties, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetRedirectUrisAsync(ProviderClient application, ImmutableArray<string> uris, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetRequirementsAsync(ProviderClient application, ImmutableArray<string> requirements, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetSettingsAsync(ProviderClient application, ImmutableDictionary<string, string> settings, CancellationToken cancellationToken) => throw ReadOnly();

    // The directory has no listing: metadata-document clients exist only while cached.
    public ValueTask<long> CountAsync(CancellationToken cancellationToken) => throw NoQueries();
    public ValueTask<long> CountAsync<TResult>(Func<IQueryable<ProviderClient>, IQueryable<TResult>> query, CancellationToken cancellationToken) => throw NoQueries();
    public ValueTask<TResult?> GetAsync<TState, TResult>(Func<IQueryable<ProviderClient>, TState, IQueryable<TResult>> query, TState state, CancellationToken cancellationToken) => throw NoQueries();
    public IAsyncEnumerable<ProviderClient> ListAsync(int? count, int? offset, CancellationToken cancellationToken) => throw NoQueries();
    public IAsyncEnumerable<TResult> ListAsync<TState, TResult>(Func<IQueryable<ProviderClient>, TState, IQueryable<TResult>> query, TState state, CancellationToken cancellationToken) => throw NoQueries();

    private static NotSupportedException ReadOnly() => new("Tars clients are registered through /connect/register or configuration.");
    private static NotSupportedException NoQueries() => new("The tars client directory cannot be listed.");
}
