namespace Pottmayer.Tars.Security.Identity.Provider.Abstractions;

/// <summary>
/// Something the protocol engine keeps between requests: a grant, an authorization code, a refresh token, a device
/// code, a pushed request, an interaction. Its <see cref="Payload"/> is the engine's own; the indexed fields are what
/// any engine looks artifacts up by.
/// </summary>
public sealed record ProviderArtifact
{
    public required string Id { get; init; }

    /// <summary>The engine's kind (<c>grant</c>, <c>authorization_code</c>, <c>refresh_token</c>, …).</summary>
    public required string Kind { get; init; }

    /// <summary>The grant the artifact descends from: revoking the grant revokes it.</summary>
    public string? GrantId { get; init; }

    public string? ClientId { get; init; }

    public string? Subject { get; init; }

    /// <summary><see cref="ArtifactStatuses"/>.</summary>
    public string Status { get; init; } = ArtifactStatuses.Valid;

    /// <summary>A lookup value other than the id (a hashed opaque token, for instance).</summary>
    public string? ReferenceId { get; init; }

    /// <summary>The device flow's user code.</summary>
    public string? UserCode { get; init; }

    /// <summary>A browser-side id (an interaction, a session).</summary>
    public string? Uid { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    public DateTimeOffset? ExpiresAt { get; init; }

    /// <summary>When a single-use artifact was used.</summary>
    public DateTimeOffset? ConsumedAt { get; init; }

    /// <summary>The engine's data, usually JSON.</summary>
    public string? Payload { get; init; }
}

/// <summary>The states of an artifact.</summary>
public static class ArtifactStatuses
{
    public const string Valid = "valid";
    public const string Redeemed = "redeemed";
    public const string Revoked = "revoked";
    public const string Inactive = "inactive";
}

/// <summary>Where the engine's artifacts live. Engine-neutral, so any engine can sit on the same tables.</summary>
public interface IArtifactStore
{
    Task<ProviderArtifact?> FindAsync(string id, CancellationToken cancellationToken = default);

    Task<ProviderArtifact?> FindByReferenceAsync(string referenceId, CancellationToken cancellationToken = default);

    Task<ProviderArtifact?> FindByUserCodeAsync(string userCode, CancellationToken cancellationToken = default);

    Task<ProviderArtifact?> FindByUidAsync(string uid, CancellationToken cancellationToken = default);

    /// <summary>Artifacts matching every filter given (<c>null</c>: any).</summary>
    Task<IReadOnlyList<ProviderArtifact>> ListAsync(string? kind = null, string? subject = null, string? clientId = null, string? grantId = null, CancellationToken cancellationToken = default);

    /// <summary>Creates or replaces the artifact with the same <see cref="ProviderArtifact.Id"/>.</summary>
    Task SaveAsync(ProviderArtifact artifact, CancellationToken cancellationToken = default);

    /// <summary>
    /// Creates the artifact unless one with its <see cref="ProviderArtifact.Id"/> exists. Atomic: of racing callers with
    /// the same id, one gets <c>true</c>, so a one-time value (a SAML request id, a DPoP proof) is accepted once.
    /// </summary>
    Task<bool> TryAddAsync(ProviderArtifact artifact, CancellationToken cancellationToken = default);

    /// <summary>
    /// Marks the artifact consumed when it still is <see cref="ArtifactStatuses.Valid"/>. Atomic: <c>true</c> for one
    /// caller only, so a code or a refresh token can't be used twice by racing requests.
    /// </summary>
    Task<bool> TryConsumeAsync(string id, DateTimeOffset at, CancellationToken cancellationToken = default);

    /// <summary>Revokes every artifact of the grant, the grant included. Returns how many changed.</summary>
    Task<int> RevokeGrantAsync(string grantId, CancellationToken cancellationToken = default);

    Task DeleteAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Deletes what expired before <paramref name="before"/>. Returns how many.</summary>
    Task<int> PruneAsync(DateTimeOffset before, CancellationToken cancellationToken = default);
}
