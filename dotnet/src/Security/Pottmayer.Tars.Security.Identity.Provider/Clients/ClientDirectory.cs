using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;

namespace Pottmayer.Tars.Security.Identity.Provider.Clients;

/// <summary>Looks a client up in the configured ones, then the <see cref="IClientStore"/>, then its metadata document.</summary>
public sealed class ClientDirectory(
    IOptionsMonitor<IdentityProviderOptions> options, IClientStore store, ClientIdMetadataDocumentFetcher documents) : IClientDirectory
{
    public async Task<ProviderClient?> FindAsync(string clientId, CancellationToken cancellationToken = default)
    {
        if (options.CurrentValue.Clients.FirstOrDefault(c => c.ClientId == clientId) is { } configured)
            return ConfiguredClients.ToClient(configured);

        if (ClientIdMetadataDocumentUrls.IsMetadataDocumentClientId(clientId))
            return await documents.FetchAsync(clientId, cancellationToken);

        return await store.FindAsync(clientId, cancellationToken);
    }
}
