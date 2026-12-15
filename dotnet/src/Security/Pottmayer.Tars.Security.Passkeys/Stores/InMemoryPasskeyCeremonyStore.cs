using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Passkeys.Abstractions;

namespace Pottmayer.Tars.Security.Passkeys.Stores;

/// <summary>
/// Ceremonies in process memory: fine for one instance, where a restart only means trying again. Several
/// instances need a shared store. Expired ceremonies are dropped as new ones come in.
/// </summary>
public sealed class InMemoryPasskeyCeremonyStore(TimeProvider time) : IPasskeyCeremonyStore
{
    private readonly ConcurrentDictionary<string, (PasskeyChallenge Challenge, DateTimeOffset ExpiresAt)> _ceremonies = new();

    public Task StoreAsync(string ceremonyId, PasskeyChallenge challenge, DateTimeOffset expiresAt, CancellationToken cancellationToken = default)
    {
        var now = time.GetUtcNow();
        foreach (var (id, entry) in _ceremonies)
            if (entry.ExpiresAt <= now)
                _ceremonies.TryRemove(id, out _);

        _ceremonies[ceremonyId] = (challenge, expiresAt);
        return Task.CompletedTask;
    }

    public Task<PasskeyChallenge?> ConsumeAsync(string ceremonyId, CancellationToken cancellationToken = default)
    {
        var found = _ceremonies.TryRemove(ceremonyId, out var entry) && entry.ExpiresAt > time.GetUtcNow();
        return Task.FromResult(found ? entry.Challenge : null);
    }
}
