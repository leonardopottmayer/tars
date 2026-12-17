namespace Pottmayer.Tars.FeatureFlags.Abstractions;

/// <summary>
/// The flags' administration side: the state of every flag and the cache of overrides. Code reads a
/// flag through OpenFeature (<c>IFeatureClient.GetBooleanValueAsync</c>), answered by the Tars provider
/// from these states.
/// </summary>
public interface IFeatureFlags
{
    /// <summary>The state of every declared flag, in declaration order.</summary>
    ValueTask<IReadOnlyList<FeatureFlagState>> GetAllAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// Drops the cached overrides, so the next call reads the store again. Call it after an
    /// override is written and committed.
    /// </summary>
    void Invalidate();
}
