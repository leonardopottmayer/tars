using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Identity.Abstractions.Stores;

namespace Pottmayer.Tars.Security.Identity.Stores;

/// <summary>In-memory <see cref="IDpopReplayStore"/>. For development and single-instance only.</summary>
public sealed class InMemoryDpopReplayStore(TimeProvider time) : IDpopReplayStore
{
    private readonly ConcurrentDictionary<string, DateTimeOffset> _seen = new();

    public ValueTask<bool> TryUseAsync(string jti, DateTimeOffset expiresAt, CancellationToken cancellationToken = default)
    {
        var now = time.GetUtcNow();
        foreach (var (key, until) in _seen)
            if (until < now)
                _seen.TryRemove(key, out _);

        return ValueTask.FromResult(_seen.TryAdd(jti, expiresAt));
    }
}
