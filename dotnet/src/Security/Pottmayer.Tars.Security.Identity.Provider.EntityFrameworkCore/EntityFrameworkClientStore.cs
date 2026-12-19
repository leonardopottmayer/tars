using Microsoft.EntityFrameworkCore;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore;

/// <summary><see cref="IClientStore"/> over the <c>tars_idp_client</c> table of one database.</summary>
public sealed class EntityFrameworkClientStore(IDataContextFactory contexts, string databaseKey) : IClientStore
{
    private readonly ProviderDatabase _database = new(contexts, databaseKey);

    public Task<ProviderClient?> FindAsync(string clientId, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, ct) => db.Set<ProviderClient>().AsNoTracking().FirstOrDefaultAsync(c => c.ClientId == clientId, ct), cancellationToken);

    public Task CreateAsync(ProviderClient client, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, _) => { db.Add(client); return Task.CompletedTask; }, cancellationToken);

    public Task DeleteAsync(string clientId, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, ct) => db.Set<ProviderClient>().Where(c => c.ClientId == clientId).ExecuteDeleteAsync(ct), cancellationToken);
}
