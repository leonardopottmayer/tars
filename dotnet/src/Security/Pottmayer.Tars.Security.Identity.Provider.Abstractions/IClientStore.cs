namespace Pottmayer.Tars.Security.Identity.Provider.Abstractions;

/// <summary>
/// Where the clients registered through dynamic registration live (configured clients come from the options, and
/// metadata-document clients from their URL).
/// </summary>
public interface IClientStore
{
    Task<ProviderClient?> FindAsync(string clientId, CancellationToken cancellationToken = default);

    Task CreateAsync(ProviderClient client, CancellationToken cancellationToken = default);

    Task DeleteAsync(string clientId, CancellationToken cancellationToken = default);
}

/// <summary>Finds a client wherever it comes from: the configured ones, the <see cref="IClientStore"/>, a metadata document.</summary>
public interface IClientDirectory
{
    /// <summary>The client, or <c>null</c> when no source knows it (or its metadata document is refused).</summary>
    Task<ProviderClient?> FindAsync(string clientId, CancellationToken cancellationToken = default);
}
