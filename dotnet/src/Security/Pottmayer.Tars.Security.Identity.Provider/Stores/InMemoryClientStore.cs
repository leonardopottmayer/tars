using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.Stores;

/// <summary>In-memory <see cref="IClientStore"/>. For development and tests: registered clients are lost on restart.</summary>
public sealed class InMemoryClientStore : IClientStore
{
    private readonly ConcurrentDictionary<string, ProviderClient> _clients = new(StringComparer.Ordinal);

    public Task<ProviderClient?> FindAsync(string clientId, CancellationToken cancellationToken = default)
        => Task.FromResult(_clients.GetValueOrDefault(clientId));

    public Task CreateAsync(ProviderClient client, CancellationToken cancellationToken = default)
    {
        if (!_clients.TryAdd(client.ClientId, client))
            throw new InvalidOperationException($"The client '{client.ClientId}' already exists.");
        return Task.CompletedTask;
    }

    public Task DeleteAsync(string clientId, CancellationToken cancellationToken = default)
    {
        _clients.TryRemove(clientId, out _);
        return Task.CompletedTask;
    }
}
