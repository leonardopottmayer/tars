using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.Stores;

/// <summary>In-memory <see cref="IArtifactStore"/>. For development and tests: codes and refresh tokens are lost on restart.</summary>
public sealed class InMemoryArtifactStore : IArtifactStore
{
    private readonly ConcurrentDictionary<string, ProviderArtifact> _artifacts = new(StringComparer.Ordinal);
    private readonly Lock _consume = new();

    public Task<ProviderArtifact?> FindAsync(string id, CancellationToken cancellationToken = default)
        => Task.FromResult(_artifacts.GetValueOrDefault(id));

    public Task<ProviderArtifact?> FindByReferenceAsync(string referenceId, CancellationToken cancellationToken = default)
        => Task.FromResult(_artifacts.Values.FirstOrDefault(a => a.ReferenceId == referenceId));

    public Task<ProviderArtifact?> FindByUserCodeAsync(string userCode, CancellationToken cancellationToken = default)
        => Task.FromResult(_artifacts.Values.FirstOrDefault(a => a.UserCode == userCode && a.Kind != "interaction"));

    public Task<ProviderArtifact?> FindByUidAsync(string uid, CancellationToken cancellationToken = default)
        => Task.FromResult(_artifacts.Values.FirstOrDefault(a => a.Uid == uid));

    public Task<IReadOnlyList<ProviderArtifact>> ListAsync(string? kind = null, string? subject = null, string? clientId = null, string? grantId = null, CancellationToken cancellationToken = default)
        => Task.FromResult<IReadOnlyList<ProviderArtifact>>(_artifacts.Values
            .Where(a => (kind is null || a.Kind == kind) && (subject is null || a.Subject == subject)
                        && (clientId is null || a.ClientId == clientId) && (grantId is null || a.GrantId == grantId))
            .ToList());

    public Task SaveAsync(ProviderArtifact artifact, CancellationToken cancellationToken = default)
    {
        _artifacts[artifact.Id] = artifact;
        return Task.CompletedTask;
    }

    public Task<bool> TryAddAsync(ProviderArtifact artifact, CancellationToken cancellationToken = default)
        => Task.FromResult(_artifacts.TryAdd(artifact.Id, artifact));

    public Task<bool> TryConsumeAsync(string id, DateTimeOffset at, CancellationToken cancellationToken = default)
    {
        lock (_consume)
        {
            if (!_artifacts.TryGetValue(id, out var a) || a.Status != ArtifactStatuses.Valid)
                return Task.FromResult(false);
            _artifacts[id] = a with { Status = ArtifactStatuses.Redeemed, ConsumedAt = at };
            return Task.FromResult(true);
        }
    }

    public Task<int> RevokeGrantAsync(string grantId, CancellationToken cancellationToken = default)
    {
        var count = 0;
        foreach (var a in _artifacts.Values.Where(a => (a.GrantId == grantId || a.Id == grantId) && a.Status != ArtifactStatuses.Revoked))
        {
            _artifacts[a.Id] = a with { Status = ArtifactStatuses.Revoked };
            count++;
        }
        return Task.FromResult(count);
    }

    public Task DeleteAsync(string id, CancellationToken cancellationToken = default)
    {
        _artifacts.TryRemove(id, out _);
        return Task.CompletedTask;
    }

    public Task<int> PruneAsync(DateTimeOffset before, CancellationToken cancellationToken = default)
    {
        var expired = _artifacts.Values.Where(a => a.ExpiresAt < before).Select(a => a.Id).ToList();
        foreach (var id in expired)
            _artifacts.TryRemove(id, out _);
        return Task.FromResult(expired.Count);
    }
}
