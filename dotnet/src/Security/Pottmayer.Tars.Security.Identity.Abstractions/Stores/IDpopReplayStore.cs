namespace Pottmayer.Tars.Security.Identity.Abstractions.Stores;

/// <summary>
/// Remembers the <c>jti</c> of the DPoP proofs seen (RFC 9449, section 11.1), so a proof works only once.
/// Shared by every instance of a service: an in-memory store is right only for a single instance.
/// </summary>
public interface IDpopReplayStore
{
    /// <summary>
    /// Records <paramref name="jti"/> until <paramref name="expiresAt"/>. Atomic: <c>true</c> for the first caller
    /// only, <c>false</c> when it was already recorded.
    /// </summary>
    ValueTask<bool> TryUseAsync(string jti, DateTimeOffset expiresAt, CancellationToken cancellationToken = default);
}
