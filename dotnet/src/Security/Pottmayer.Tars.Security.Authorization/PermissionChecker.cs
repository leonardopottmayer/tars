using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Security.Authorization.Abstractions;

namespace Pottmayer.Tars.Security.Authorization;

/// <summary>
/// Expands a subject's grants against the catalog into a flat set of keys and caches it per subject, in the
/// <see cref="ICacheStore"/>, for <see cref="CacheDuration"/> or until invalidated. With a shared cache (Redis) an
/// invalidation reaches every instance. The keys and values are the ones tars-authorization uses in Node.
/// </summary>
internal sealed class PermissionChecker(IPermissionCatalog catalog, IServiceScopeFactory scopeFactory, ICacheStore cache, TimeSpan cacheDuration)
    : IPermissionChecker
{
    // InvalidateAll can't list a shared cache's keys, so entries carry a generation that it moves on.
    private const string GenerationKey = "authz:generation";

    private int _version;

    /// <summary>How long a subject's permissions stay cached.</summary>
    public TimeSpan CacheDuration => cacheDuration;

    public async ValueTask<bool> HasAsync(string subjectId, string permission, CancellationToken cancellationToken = default)
    {
        if (catalog.Find(permission) is null)
            throw new InvalidOperationException(
                $"Permission '{permission}' is not declared. Declare it with AddTarsPermissionDefinitions.");

        return (await GetEffectiveAsync(subjectId, cancellationToken)).Contains(permission);
    }

    public async ValueTask<IReadOnlySet<string>> GetEffectiveAsync(string subjectId, CancellationToken cancellationToken = default)
    {
        var key = await SubjectKeyAsync(subjectId, cancellationToken);
        if (await cache.GetAsync<string[]>(key, cancellationToken) is { } cached)
            return cached.ToHashSet(StringComparer.Ordinal);

        var version = Volatile.Read(ref _version);

        await using var scope = scopeFactory.CreateAsyncScope();
        var store = scope.ServiceProvider.GetRequiredService<IAuthorizationStore>();
        var grants = await store.GetGrantsAsync(subjectId, cancellationToken);
        var effective = Expand(grants);

        // An invalidation in this process during the load means the grants read may already be stale: use them for
        // this call, but do not cache them.
        // ponytail: an invalidation on another instance during the load is not seen; the stale entry lives until
        // CacheDuration, as in Node.
        if (version == Volatile.Read(ref _version))
            await cache.SetAsync(key, effective.ToArray(), new CacheEntryOptions(cacheDuration), cancellationToken);

        return effective;
    }

    public async ValueTask InvalidateAsync(string subjectId, CancellationToken cancellationToken = default)
    {
        Interlocked.Increment(ref _version);
        await cache.RemoveAsync(await SubjectKeyAsync(subjectId, cancellationToken), cancellationToken);
    }

    public async ValueTask InvalidateAllAsync(CancellationToken cancellationToken = default)
    {
        Interlocked.Increment(ref _version);
        await cache.IncrementAsync(GenerationKey, ct: cancellationToken);
    }

    private async ValueTask<string> SubjectKeyAsync(string subjectId, CancellationToken cancellationToken)
        => $"authz:{await cache.GetAsync<long>(GenerationKey, cancellationToken)}:{subjectId}";

    private HashSet<string> Expand(AuthorizationGrants grants)
    {
        var granted = grants.RolePatterns.Concat(grants.Allowed).ToArray();

        return catalog.Definitions
            .Select(d => d.Key)
            .Where(key => PermissionPatterns.IsGranted(key, granted, grants.Denied))
            .ToHashSet(StringComparer.Ordinal);
    }
}
