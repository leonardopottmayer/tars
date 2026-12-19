namespace Pottmayer.Tars.Security.Identity.Provider.Interactions;

/// <summary>
/// A request waiting for the user (spec/identity-provider.md, "Interactions"): the application's pages read and
/// complete it, then the browser goes back to <see cref="ResumeUrl"/>, where the engine finishes the request.
/// </summary>
public sealed record ProviderInteraction
{
    public required string Id { get; init; }

    /// <summary><c>login</c> or <c>consent</c>: which page the user is on.</summary>
    public required string Prompt { get; init; }

    public required string ClientId { get; init; }

    /// <summary>The client's name when the interaction started, for a client the directory doesn't know (a SAML service provider).</summary>
    public string? ClientName { get; init; }

    /// <summary>No consent screen: a first-party client, or a SAML service provider.</summary>
    public bool SkipConsent { get; init; }

    public IReadOnlyList<string> Scopes { get; init; } = [];

    public IReadOnlyList<string> Resources { get; init; } = [];

    /// <summary>Where the browser goes when the interaction is done; the provider adds <c>interaction={id}</c>.</summary>
    public required string ResumeUrl { get; init; }

    /// <summary>The SHA-256 of the browser's interaction cookie, so the id works only in that browser.</summary>
    public required string BrowserKeyHash { get; init; }

    public DateTimeOffset ExpiresAt { get; init; }

    /// <summary>Show the consent screen even when everything was granted before (<c>prompt=consent</c>).</summary>
    public bool ForceConsent { get; init; }

    public string? Subject { get; init; }

    public DateTimeOffset? AuthTime { get; init; }

    public IReadOnlyList<string> Amr { get; init; } = [];

    /// <summary>The scopes granted, once consent is done (or not needed).</summary>
    public IReadOnlyList<string>? GrantedScopes { get; init; }

    /// <summary>The user refused: the client gets <c>access_denied</c>.</summary>
    public bool Aborted { get; init; }

    /// <summary>Done: the user is known and the scopes granted, or the user refused.</summary>
    public bool IsComplete => Aborted || (Subject is not null && GrantedScopes is not null);

    /// <summary>The device flow's user code, when the interaction is for one.</summary>
    public string? UserCode { get; init; }
}
