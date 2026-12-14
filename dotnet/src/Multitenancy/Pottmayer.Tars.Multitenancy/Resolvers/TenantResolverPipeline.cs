using Pottmayer.Tars.Multitenancy.Abstractions.Resolvers;

namespace Pottmayer.Tars.Multitenancy.Resolvers;

/// <summary>
/// Default implementation of <see cref="ITenantResolverPipeline"/>.
/// Reads every registered resolver: the first resolved result wins when all that resolve agree,
/// and sources that name different tenants give <see cref="TenantResolutionResult.Mismatch"/>.
/// </summary>
public sealed class TenantResolverPipeline : ITenantResolverPipeline
{
    private readonly IReadOnlyList<ITenantResolver> _resolvers;

    public TenantResolverPipeline(IEnumerable<ITenantResolver> resolvers)
    {
        _resolvers = (resolvers ?? throw new ArgumentNullException(nameof(resolvers))).ToList();
    }

    /// <inheritdoc/>
    public async ValueTask<TenantResolutionResult> ResolveAsync(
        TenantResolutionRequest request,
        CancellationToken cancellationToken = default)
    {
        return await ResolveAllAsync(_resolvers, request, cancellationToken).ConfigureAwait(false);
    }

    internal static async ValueTask<TenantResolutionResult> ResolveAllAsync(
        IReadOnlyList<ITenantResolver> resolvers,
        TenantResolutionRequest request,
        CancellationToken cancellationToken)
    {
        TenantResolutionResult? first = null;
        foreach (var resolver in resolvers)
        {
            var result = await resolver.ResolveAsync(request, cancellationToken).ConfigureAwait(false);
            if (result.IsMismatch)
                return result;
            if (!result.IsResolved)
                continue;
            if (first is null)
                first = result;
            else if (!string.Equals(first.TenantKey, result.TenantKey, StringComparison.Ordinal))
                return TenantResolutionResult.Mismatch();
        }
        return first ?? TenantResolutionResult.Unresolved();
    }
}
