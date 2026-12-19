namespace Pottmayer.Tars.Security.Identity.AspNetCore.Options;

/// <summary>
/// This service as an OAuth protected resource (RFC 9728): what it publishes at
/// <c>/.well-known/oauth-protected-resource</c> and names in its <c>WWW-Authenticate</c> challenge. Off while
/// <see cref="Resource"/> is empty.
/// </summary>
public sealed class ProtectedResourceOptions
{
    /// <summary>The resource's URL (<c>https://api.example/mcp</c>): also accepted as a token audience.</summary>
    public string? Resource { get; init; }

    /// <summary>The issuers whose tokens it accepts.</summary>
    public IReadOnlyList<string> AuthorizationServers { get; init; } = [];

    /// <summary>The scopes it understands, published as <c>scopes_supported</c>.</summary>
    public IReadOnlyList<string> Scopes { get; init; } = [];
}
