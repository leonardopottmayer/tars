using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.Clients;

/// <summary>Turns the configured clients into <see cref="ProviderClient"/>s.</summary>
internal static class ConfiguredClients
{
    public static ProviderClient ToClient(ConfiguredClientOptions o) => new()
    {
        ClientId = o.ClientId,
        Source = ProviderClientSource.Configured,
        ClientSecretHash = string.IsNullOrEmpty(o.ClientSecret) ? null : ClientSecretHashes.Hash(o.ClientSecret),
        TokenEndpointAuthMethod = o.TokenEndpointAuthMethod,
        ClientName = o.ClientName,
        ClientUri = o.ClientUri,
        LogoUri = o.LogoUri,
        RedirectUris = o.RedirectUris,
        GrantTypes = o.GrantTypes,
        Scopes = o.Scopes,
        Jwks = o.Jwks,
        JwksUri = o.JwksUri,
        TlsClientAuthSubjectDn = o.TlsClientAuthSubjectDn,
        RequirePushedAuthorizationRequests = o.RequirePushedAuthorizationRequests,
        DpopBoundAccessTokens = o.DpopBoundAccessTokens,
        FirstParty = o.FirstParty,
    };
}
