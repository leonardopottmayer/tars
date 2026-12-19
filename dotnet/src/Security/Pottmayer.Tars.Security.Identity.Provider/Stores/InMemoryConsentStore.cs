using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.Stores;

/// <summary>In-memory <see cref="IConsentStore"/>. For development and tests.</summary>
public sealed class InMemoryConsentStore : IConsentStore
{
    private readonly ConcurrentDictionary<(string Subject, string ClientId), ProviderConsent> _consents = new();

    public Task<ProviderConsent?> FindAsync(string subject, string clientId, CancellationToken cancellationToken = default)
        => Task.FromResult(_consents.GetValueOrDefault((subject, clientId)));

    public Task<IReadOnlyList<ProviderConsent>> ListAsync(string subject, CancellationToken cancellationToken = default)
        => Task.FromResult<IReadOnlyList<ProviderConsent>>(_consents.Values.Where(c => c.Subject == subject).ToList());

    public Task SaveAsync(ProviderConsent consent, CancellationToken cancellationToken = default)
    {
        _consents[(consent.Subject, consent.ClientId)] = consent;
        return Task.CompletedTask;
    }

    public Task DeleteAsync(string subject, string clientId, CancellationToken cancellationToken = default)
    {
        _consents.TryRemove((subject, clientId), out _);
        return Task.CompletedTask;
    }
}
