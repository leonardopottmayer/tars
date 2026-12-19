using Microsoft.EntityFrameworkCore;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore;

/// <summary><see cref="IConsentStore"/> over the <c>tars_idp_consent</c> table of one database.</summary>
public sealed class EntityFrameworkConsentStore(IDataContextFactory contexts, string databaseKey) : IConsentStore
{
    private readonly ProviderDatabase _database = new(contexts, databaseKey);

    public Task<ProviderConsent?> FindAsync(string subject, string clientId, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, ct) => db.Set<ProviderConsent>().AsNoTracking()
            .FirstOrDefaultAsync(c => c.Subject == subject && c.ClientId == clientId, ct), cancellationToken);

    public Task<IReadOnlyList<ProviderConsent>> ListAsync(string subject, CancellationToken cancellationToken = default)
        => _database.RunAsync<IReadOnlyList<ProviderConsent>>(async (db, ct) => await db.Set<ProviderConsent>().AsNoTracking()
            .Where(c => c.Subject == subject).ToListAsync(ct).ConfigureAwait(false), cancellationToken);

    public Task SaveAsync(ProviderConsent consent, CancellationToken cancellationToken = default)
        => _database.RunAsync(async (db, ct) =>
        {
            var existing = await db.Set<ProviderConsent>().FindAsync([consent.Subject, consent.ClientId], ct).ConfigureAwait(false);
            if (existing is null)
                db.Add(consent);
            else
                db.Entry(existing).CurrentValues.SetValues(consent);
        }, cancellationToken);

    public Task DeleteAsync(string subject, string clientId, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, ct) => db.Set<ProviderConsent>()
            .Where(c => c.Subject == subject && c.ClientId == clientId).ExecuteDeleteAsync(ct), cancellationToken);
}
