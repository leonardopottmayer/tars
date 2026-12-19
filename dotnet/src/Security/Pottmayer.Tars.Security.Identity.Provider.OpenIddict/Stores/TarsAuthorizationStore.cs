using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using System.Text.Json;
using OpenIddict.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Stores;

/// <summary>OpenIddict's authorizations (grants), kept in the tars <see cref="IArtifactStore"/>.</summary>
public sealed class TarsAuthorizationStore(IArtifactStore artifacts) : IOpenIddictAuthorizationStore<TarsAuthorization>
{
    public ValueTask<TarsAuthorization> InstantiateAsync(CancellationToken cancellationToken) => new(new TarsAuthorization());

    public ValueTask CreateAsync(TarsAuthorization authorization, CancellationToken cancellationToken)
        => new(artifacts.SaveAsync(authorization.ToArtifact(), cancellationToken));

    public ValueTask UpdateAsync(TarsAuthorization authorization, CancellationToken cancellationToken)
        => new(artifacts.SaveAsync(authorization.ToArtifact(), cancellationToken));

    public ValueTask DeleteAsync(TarsAuthorization authorization, CancellationToken cancellationToken)
        => new(artifacts.DeleteAsync(authorization.Id, cancellationToken));

    public async ValueTask<TarsAuthorization?> FindByIdAsync(string identifier, CancellationToken cancellationToken)
    {
        var a = await artifacts.FindAsync(identifier, cancellationToken);
        return a?.Kind == TarsAuthorization.Kind ? TarsAuthorization.FromArtifact(a) : null;
    }

    public async IAsyncEnumerable<TarsAuthorization> FindAsync(string? subject, string? client, string? status, string? type, ImmutableArray<string>? scopes, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        foreach (var a in await List(subject, client, cancellationToken))
            if ((status is null || a.Status == status) && (type is null || a.Type == type)
                && (scopes is null || scopes.Value.All(a.Scopes.Contains)))
                yield return a;
    }

    public IAsyncEnumerable<TarsAuthorization> FindByApplicationIdAsync(string identifier, CancellationToken cancellationToken)
        => FindAsync(null, identifier, null, null, null, cancellationToken);

    public IAsyncEnumerable<TarsAuthorization> FindBySubjectAsync(string subject, CancellationToken cancellationToken)
        => FindAsync(subject, null, null, null, null, cancellationToken);

    public ValueTask<string?> GetIdAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.Id);
    public ValueTask<string?> GetApplicationIdAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.ApplicationId);
    public ValueTask<DateTimeOffset?> GetCreationDateAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.CreationDate);
    public ValueTask<ImmutableDictionary<string, JsonElement>> GetPropertiesAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.Properties);
    public ValueTask<ImmutableArray<string>> GetScopesAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.Scopes);
    public ValueTask<string?> GetStatusAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.Status);
    public ValueTask<string?> GetSubjectAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.Subject);
    public ValueTask<string?> GetTypeAsync(TarsAuthorization authorization, CancellationToken cancellationToken) => new(authorization.Type);

    public ValueTask SetApplicationIdAsync(TarsAuthorization authorization, string? identifier, CancellationToken cancellationToken) { authorization.ApplicationId = identifier; return default; }
    public ValueTask SetCreationDateAsync(TarsAuthorization authorization, DateTimeOffset? date, CancellationToken cancellationToken) { authorization.CreationDate = date; return default; }
    public ValueTask SetPropertiesAsync(TarsAuthorization authorization, ImmutableDictionary<string, JsonElement> properties, CancellationToken cancellationToken) { authorization.Properties = properties; return default; }
    public ValueTask SetScopesAsync(TarsAuthorization authorization, ImmutableArray<string> scopes, CancellationToken cancellationToken) { authorization.Scopes = scopes; return default; }
    public ValueTask SetStatusAsync(TarsAuthorization authorization, string? status, CancellationToken cancellationToken) { authorization.Status = status; return default; }
    public ValueTask SetSubjectAsync(TarsAuthorization authorization, string? subject, CancellationToken cancellationToken) { authorization.Subject = subject; return default; }
    public ValueTask SetTypeAsync(TarsAuthorization authorization, string? type, CancellationToken cancellationToken) { authorization.Type = type; return default; }

    public async ValueTask<long> RevokeAsync(string? subject, string? client, string? status, string? type, CancellationToken cancellationToken)
    {
        long count = 0;
        await foreach (var a in FindAsync(subject, client, status, type, null, cancellationToken))
            count += await artifacts.RevokeGrantAsync(a.Id, cancellationToken);
        return count;
    }

    public ValueTask<long> RevokeByApplicationIdAsync(string identifier, CancellationToken cancellationToken)
        => RevokeAsync(null, identifier, null, null, cancellationToken);

    public ValueTask<long> RevokeBySubjectAsync(string subject, CancellationToken cancellationToken)
        => RevokeAsync(subject, null, null, null, cancellationToken);

    /// <summary>Grants have no expiry of their own: they go when they are no longer valid and nothing is left in them.</summary>
    public async ValueTask<long> PruneAsync(DateTimeOffset threshold, CancellationToken cancellationToken)
    {
        long count = 0;
        foreach (var a in await List(null, null, cancellationToken))
        {
            if (a.Status == ArtifactStatuses.Valid || a.CreationDate >= threshold
                || (await artifacts.ListAsync(grantId: a.Id, cancellationToken: cancellationToken)).Any(t => t.Id != a.Id))
                continue;
            await artifacts.DeleteAsync(a.Id, cancellationToken);
            count++;
        }
        return count;
    }

    public ValueTask<long> CountAsync(CancellationToken cancellationToken) => throw NoQueries();
    public ValueTask<long> CountAsync<TResult>(Func<IQueryable<TarsAuthorization>, IQueryable<TResult>> query, CancellationToken cancellationToken) => throw NoQueries();
    public ValueTask<TResult?> GetAsync<TState, TResult>(Func<IQueryable<TarsAuthorization>, TState, IQueryable<TResult>> query, TState state, CancellationToken cancellationToken) => throw NoQueries();
    public IAsyncEnumerable<TarsAuthorization> ListAsync(int? count, int? offset, CancellationToken cancellationToken) => throw NoQueries();
    public IAsyncEnumerable<TResult> ListAsync<TState, TResult>(Func<IQueryable<TarsAuthorization>, TState, IQueryable<TResult>> query, TState state, CancellationToken cancellationToken) => throw NoQueries();

    private async Task<IEnumerable<TarsAuthorization>> List(string? subject, string? client, CancellationToken cancellationToken)
        => (await artifacts.ListAsync(TarsAuthorization.Kind, subject, client, cancellationToken: cancellationToken)).Select(TarsAuthorization.FromArtifact);

    private static NotSupportedException NoQueries() => new("Use the tars IArtifactStore to query grants.");
}
