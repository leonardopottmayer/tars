using Pottmayer.Tars.Multitenancy.Abstractions.Resolvers;

namespace Pottmayer.Tars.Multitenancy.Resolvers;

/// <summary>
/// Reads a fixed list of resolvers as <see cref="TenantResolverPipeline"/> does: the first resolved
/// result when all agree, a mismatch when two name different tenants.
/// Use when you want to compose resolvers manually rather than using the pipeline.
/// </summary>
public sealed class CompositeTenantResolver : ITenantResolver
{
    private readonly IReadOnlyList<ITenantResolver> _resolvers;

    public CompositeTenantResolver(IEnumerable<ITenantResolver> resolvers)
    {
        _resolvers = (resolvers ?? throw new ArgumentNullException(nameof(resolvers))).ToList();
    }

    /// <inheritdoc/>
    public async ValueTask<TenantResolutionResult> ResolveAsync(
        TenantResolutionRequest request,
        CancellationToken cancellationToken = default)
    {
        return await TenantResolverPipeline.ResolveAllAsync(_resolvers, request, cancellationToken).ConfigureAwait(false);
    }
}
