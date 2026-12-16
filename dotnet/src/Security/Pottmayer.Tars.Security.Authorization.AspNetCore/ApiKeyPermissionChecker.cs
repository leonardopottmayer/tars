using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Pottmayer.Tars.Security.Authorization.Abstractions;

namespace Pottmayer.Tars.Security.Authorization.AspNetCore;

/// <summary>
/// Bounds a request made with a listed API key to the key's permissions: what the owner holds <b>and</b>
/// the key lists. Sessions, full keys, work outside a request (bots, jobs) and checks about another
/// subject pass straight through. Wraps the cached checker, so a change to the owner's grants still
/// applies at once.
/// </summary>
internal sealed class ApiKeyPermissionChecker(IPermissionChecker inner, IHttpContextAccessor http) : IPermissionChecker
{
    public async ValueTask<bool> HasAsync(string subjectId, string permission, CancellationToken cancellationToken = default)
        => await inner.HasAsync(subjectId, permission, cancellationToken)
           && (KeyList(subjectId) is not { } listed || listed.Contains(permission));

    public async ValueTask<IReadOnlySet<string>> GetEffectiveAsync(string subjectId, CancellationToken cancellationToken = default)
    {
        var effective = await inner.GetEffectiveAsync(subjectId, cancellationToken);
        return KeyList(subjectId) is { } listed ? effective.Where(listed.Contains).ToHashSet(StringComparer.Ordinal) : effective;
    }

    public ValueTask InvalidateAsync(string subjectId, CancellationToken cancellationToken = default) => inner.InvalidateAsync(subjectId, cancellationToken);

    public ValueTask InvalidateAllAsync(CancellationToken cancellationToken = default) => inner.InvalidateAllAsync(cancellationToken);

    /// <summary>The key's permissions when this request uses a listed key of <paramref name="subjectId"/>; otherwise null.</summary>
    private HashSet<string>? KeyList(string subjectId)
    {
        var user = http.HttpContext?.User;
        if (user?.FindFirst(ApiKeyClaims.KeyId) is null
            || user.FindFirstValue(ApiKeyClaims.Access) == ApiKeyClaims.FullAccess
            || (user.FindFirstValue("sub") ?? user.FindFirstValue(ClaimTypes.NameIdentifier)) != subjectId)
            return null;

        return user.FindAll(ApiKeyClaims.Permission).Select(c => c.Value).ToHashSet(StringComparer.Ordinal);
    }
}
