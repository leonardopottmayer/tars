namespace Pottmayer.Tars.Security.Identity.Provider.Abstractions;

/// <summary>Where a client came from (spec/identity-provider.md, "Clients").</summary>
public enum ProviderClientSource
{
    /// <summary>Configured by the application; the only kind that can be first-party.</summary>
    Configured,

    /// <summary>Registered through dynamic client registration (RFC 7591).</summary>
    Registered,

    /// <summary>Known through its Client ID Metadata Document: the <c>client_id</c> is the document's URL.</summary>
    MetadataDocument,
}

/// <summary>
/// An OAuth client. Field names follow RFC 7591's client metadata, so a registration request maps onto it as is.
/// </summary>
public sealed record ProviderClient
{
    public required string ClientId { get; init; }

    public ProviderClientSource Source { get; init; } = ProviderClientSource.Configured;

    /// <summary>The hash of the secret (<see cref="ClientSecretHashes"/>), for the secret-based methods; never the secret.</summary>
    public string? ClientSecretHash { get; init; }

    /// <summary><c>client_secret_basic</c>, <c>client_secret_post</c>, <c>private_key_jwt</c>, <c>tls_client_auth</c>, <c>self_signed_tls_client_auth</c> or <c>none</c> (a public client).</summary>
    public string TokenEndpointAuthMethod { get; init; } = ClientAuthMethods.None;

    public string? ClientName { get; init; }

    public string? ClientUri { get; init; }

    public string? LogoUri { get; init; }

    public IReadOnlyList<string> RedirectUris { get; init; } = [];

    /// <summary>The grant types the client may use; by default the authorization code with refresh tokens.</summary>
    public IReadOnlyList<string> GrantTypes { get; init; } = [Abstractions.GrantTypes.AuthorizationCode, Abstractions.GrantTypes.RefreshToken];

    /// <summary>The scopes the client may ask for; empty means every scope of the catalog.</summary>
    public IReadOnlyList<string> Scopes { get; init; } = [];

    /// <summary>The client's public keys as a JWK Set JSON, for <c>private_key_jwt</c> and <c>self_signed_tls_client_auth</c>.</summary>
    public string? Jwks { get; init; }

    /// <summary>Where the client's JWK Set is, instead of <see cref="Jwks"/>.</summary>
    public string? JwksUri { get; init; }

    /// <summary>The certificate subject for <c>tls_client_auth</c>, an RFC 4514 string.</summary>
    public string? TlsClientAuthSubjectDn { get; init; }

    /// <summary>Whether every authorization request must come through PAR (RFC 9126).</summary>
    public bool RequirePushedAuthorizationRequests { get; init; }

    /// <summary>Whether every token request must carry a DPoP proof (RFC 9449).</summary>
    public bool DpopBoundAccessTokens { get; init; }

    /// <summary>First-party: the consent screen is skipped. Only for <see cref="ProviderClientSource.Configured"/>.</summary>
    public bool FirstParty { get; init; }

    public DateTimeOffset? CreatedAt { get; init; }

    /// <summary>Whether the client authenticates at the token endpoint (anything but <c>none</c>).</summary>
    public bool IsConfidential => TokenEndpointAuthMethod != ClientAuthMethods.None;
}

/// <summary>The token endpoint authentication methods of spec/identity-provider.md.</summary>
public static class ClientAuthMethods
{
    public const string ClientSecretBasic = "client_secret_basic";
    public const string ClientSecretPost = "client_secret_post";
    public const string PrivateKeyJwt = "private_key_jwt";
    public const string TlsClientAuth = "tls_client_auth";
    public const string SelfSignedTlsClientAuth = "self_signed_tls_client_auth";
    public const string None = "none";

    public static readonly IReadOnlyList<string> All =
        [ClientSecretBasic, ClientSecretPost, PrivateKeyJwt, TlsClientAuth, SelfSignedTlsClientAuth, None];

    /// <summary>The methods that use a shared secret.</summary>
    public static bool UsesSecret(string method) => method is ClientSecretBasic or ClientSecretPost;
}

/// <summary>The grant types of spec/identity-provider.md.</summary>
public static class GrantTypes
{
    public const string AuthorizationCode = "authorization_code";
    public const string RefreshToken = "refresh_token";
    public const string ClientCredentials = "client_credentials";
    public const string DeviceCode = "urn:ietf:params:oauth:grant-type:device_code";
    public const string TokenExchange = "urn:ietf:params:oauth:grant-type:token-exchange";
}
