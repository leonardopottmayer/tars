namespace Pottmayer.Tars.Security.Identity.Provider.Options;

/// <summary>
/// The provider, bound from <c>Tars:Security:IdentityProvider</c>. The issuer and the signing keys are the
/// identity's (<c>Tars:Security:Identity:Jwt</c>), so the provider's tokens are the tokens of spec/tokens.md.
/// Defaults are spec/identity-provider.md's.
/// </summary>
public sealed class IdentityProviderOptions
{
    public const string SectionName = "Tars:Security:IdentityProvider";

    public const string ValidationErrorMessage =
        "Invalid IdentityProviderOptions. EncryptionKey must be 32 bytes in base64, LoginUrl and ConsentUrl are required absolute URLs (DeviceUrl too when the device flow is on), "
        + "lifetimes must be positive, every configured client needs a ClientId and valid redirect URIs, and scopes and resources must be unique.";

    /// <summary>
    /// A 256-bit key, base64, for what the engine encrypts or signs only for itself (codes, refresh tokens, cookies).
    /// Kept in the application's secrets; every instance needs the same one. Generate it with <c>openssl rand -base64 32</c>.
    /// </summary>
    public string EncryptionKey { get; set; } = string.Empty;

    /// <summary>The application's login page; the provider adds <c>?interaction={id}</c>.</summary>
    public string LoginUrl { get; set; } = string.Empty;

    /// <summary>The application's consent page; the provider adds <c>?interaction={id}</c>.</summary>
    public string ConsentUrl { get; set; } = string.Empty;

    /// <summary>The application's device page, where the user types a user code.</summary>
    public string DeviceUrl { get; set; } = string.Empty;

    /// <summary>The page that shows an error the provider can't redirect to a client (an unknown client or redirect URI).</summary>
    public string? ErrorUrl { get; set; }

    /// <summary>The <c>aud</c> of an access token requested without <c>resource</c>.</summary>
    public string DefaultAudience { get; set; } = "tars";

    public List<ConfiguredClientOptions> Clients { get; set; } = [];

    /// <summary>The application's scopes, besides <c>openid</c>, <c>profile</c>, <c>email</c> and <c>offline_access</c>.</summary>
    public List<ScopeOptions> Scopes { get; set; } = [];

    /// <summary>The resource servers a token may be requested for (RFC 8707), by their URI.</summary>
    public List<ResourceOptions> Resources { get; set; } = [];

    public IdentityProviderLifetimes Lifetimes { get; set; } = new();

    public IdentityProviderFeatures Features { get; set; } = new();

    public RegistrationOptions Registration { get; set; } = new();

    public ClientIdMetadataDocumentOptions ClientIdMetadataDocuments { get; set; } = new();

    public MutualTlsOptions MutualTls { get; set; } = new();
}

/// <summary>A client the application configures.</summary>
public sealed class ConfiguredClientOptions
{
    public string ClientId { get; set; } = string.Empty;

    /// <summary>The secret, for the secret-based methods. Kept in the application's secrets, never in a repository.</summary>
    public string? ClientSecret { get; set; }

    public string TokenEndpointAuthMethod { get; set; } = "none";

    public string? ClientName { get; set; }

    public string? ClientUri { get; set; }

    public string? LogoUri { get; set; }

    public List<string> RedirectUris { get; set; } = [];

    public List<string> GrantTypes { get; set; } = ["authorization_code", "refresh_token"];

    public List<string> Scopes { get; set; } = [];

    public string? Jwks { get; set; }

    public string? JwksUri { get; set; }

    public string? TlsClientAuthSubjectDn { get; set; }

    public bool RequirePushedAuthorizationRequests { get; set; }

    public bool DpopBoundAccessTokens { get; set; }

    /// <summary>Skips the consent screen.</summary>
    public bool FirstParty { get; set; }
}

/// <summary>An application scope and what the consent screen says about it.</summary>
public sealed class ScopeOptions
{
    public string Name { get; set; } = string.Empty;

    public string Description { get; set; } = string.Empty;

    /// <summary>The resources a token with this scope is for; empty for any.</summary>
    public List<string> Resources { get; set; } = [];
}

/// <summary>A resource server the provider issues tokens for.</summary>
public sealed class ResourceOptions
{
    /// <summary>The resource's URI, also the <c>aud</c> of its tokens (<c>https://api.example/mcp</c>).</summary>
    public string Uri { get; set; } = string.Empty;

    /// <summary>The scopes valid for it; empty for any.</summary>
    public List<string> Scopes { get; set; } = [];
}

public sealed class IdentityProviderLifetimes
{
    public TimeSpan AuthorizationCode { get; set; } = TimeSpan.FromSeconds(60);
    public TimeSpan PushedAuthorizationRequest { get; set; } = TimeSpan.FromSeconds(60);
    public TimeSpan IdToken { get; set; } = TimeSpan.FromMinutes(15);
    public TimeSpan RefreshToken { get; set; } = TimeSpan.FromDays(30);

    /// <summary>A refresh token unused this long stops working, before <see cref="RefreshToken"/>.</summary>
    public TimeSpan RefreshTokenIdle { get; set; } = TimeSpan.FromDays(14);

    public TimeSpan DeviceCode { get; set; } = TimeSpan.FromMinutes(10);
    public TimeSpan Interaction { get; set; } = TimeSpan.FromMinutes(10);

    /// <summary>How far a DPoP proof's <c>iat</c> may be from now.</summary>
    public TimeSpan DpopProof { get; set; } = TimeSpan.FromSeconds(60);
}

/// <summary>Which optional parts of the protocol are on. All are, by default.</summary>
public sealed class IdentityProviderFeatures
{
    public bool ClientCredentials { get; set; } = true;
    public bool DeviceAuthorization { get; set; } = true;
    public bool TokenExchange { get; set; } = true;
    public bool Introspection { get; set; } = true;
    public bool Revocation { get; set; } = true;
    public bool PushedAuthorizationRequests { get; set; } = true;

    /// <summary>Every authorization request must come through PAR.</summary>
    public bool RequirePushedAuthorizationRequests { get; set; }

    public bool Dpop { get; set; } = true;
}

/// <summary>How dynamic client registration (RFC 7591) is open.</summary>
public enum RegistrationMode
{
    /// <summary>Anyone may register (the MCP default: a client registers itself).</summary>
    Open,

    /// <summary>A registration needs one of <see cref="RegistrationOptions.InitialAccessTokens"/>.</summary>
    InitialAccessToken,

    Off,
}

public sealed class RegistrationOptions
{
    public RegistrationMode Mode { get; set; } = RegistrationMode.Open;

    /// <summary>The tokens that allow a registration when <see cref="Mode"/> is <see cref="RegistrationMode.InitialAccessToken"/>.</summary>
    public List<string> InitialAccessTokens { get; set; } = [];

    /// <summary>The grant types a registered client may ask for.</summary>
    public List<string> AllowedGrantTypes { get; set; } = ["authorization_code", "refresh_token"];
}

public sealed class ClientIdMetadataDocumentOptions
{
    public bool Enabled { get; set; } = true;
    public TimeSpan FetchTimeout { get; set; } = TimeSpan.FromSeconds(5);
    public int MaxBytes { get; set; } = 5 * 1024;
    public TimeSpan MinCacheDuration { get; set; } = TimeSpan.FromMinutes(5);
    public TimeSpan MaxCacheDuration { get; set; } = TimeSpan.FromHours(24);

    /// <summary>
    /// Lets a document be fetched from a non-public address. Only for tests and development: in production it opens
    /// the provider to server-side request forgery.
    /// </summary>
    public bool AllowNonPublicAddresses { get; set; }
}

public sealed class MutualTlsOptions
{
    public bool Enabled { get; set; } = true;

    /// <summary>
    /// Reads the client certificate from the RFC 9440 <c>Client-Cert</c> header a reverse proxy sets. Only when the
    /// proxy strips that header from client requests: otherwise anyone could claim any certificate.
    /// </summary>
    public bool TrustClientCertHeader { get; set; }

    /// <summary>The base URL where the provider serves mutual TLS, when it is another host (<c>mtls_endpoint_aliases</c>).</summary>
    public string? EndpointAliasBaseUrl { get; set; }
}
