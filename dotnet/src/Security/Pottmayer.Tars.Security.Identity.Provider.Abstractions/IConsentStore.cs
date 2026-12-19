namespace Pottmayer.Tars.Security.Identity.Provider.Abstractions;

/// <summary>The scopes a user granted a client, remembered so the consent screen asks only for what is new.</summary>
public sealed record ProviderConsent(string Subject, string ClientId, IReadOnlyList<string> Scopes, DateTimeOffset GrantedAt);

/// <summary>Where consents live.</summary>
public interface IConsentStore
{
    Task<ProviderConsent?> FindAsync(string subject, string clientId, CancellationToken cancellationToken = default);

    /// <summary>Every client the user consented to, for a "connected apps" page.</summary>
    Task<IReadOnlyList<ProviderConsent>> ListAsync(string subject, CancellationToken cancellationToken = default);

    /// <summary>Creates or replaces the consent of the user for the client.</summary>
    Task SaveAsync(ProviderConsent consent, CancellationToken cancellationToken = default);

    Task DeleteAsync(string subject, string clientId, CancellationToken cancellationToken = default);
}
