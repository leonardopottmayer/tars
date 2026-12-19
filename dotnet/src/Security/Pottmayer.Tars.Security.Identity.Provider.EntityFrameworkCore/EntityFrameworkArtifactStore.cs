using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore;

/// <summary><see cref="IArtifactStore"/> over the <c>tars_idp_artifact</c> table of one database.</summary>
public sealed class EntityFrameworkArtifactStore(IDataContextFactory contexts, string databaseKey) : IArtifactStore
{
    private readonly ProviderDatabase _database = new(contexts, databaseKey);

    public Task<ProviderArtifact?> FindAsync(string id, CancellationToken cancellationToken = default)
        => FirstAsync(a => a.Id == id, cancellationToken);

    public Task<ProviderArtifact?> FindByReferenceAsync(string referenceId, CancellationToken cancellationToken = default)
        => FirstAsync(a => a.ReferenceId == referenceId, cancellationToken);

    public Task<ProviderArtifact?> FindByUserCodeAsync(string userCode, CancellationToken cancellationToken = default)
        => FirstAsync(a => a.UserCode == userCode && a.Kind != "interaction", cancellationToken);

    public Task<ProviderArtifact?> FindByUidAsync(string uid, CancellationToken cancellationToken = default)
        => FirstAsync(a => a.Uid == uid, cancellationToken);

    public Task<IReadOnlyList<ProviderArtifact>> ListAsync(string? kind = null, string? subject = null, string? clientId = null, string? grantId = null, CancellationToken cancellationToken = default)
        => _database.RunAsync<IReadOnlyList<ProviderArtifact>>(async (db, ct) => await db.Set<ProviderArtifact>().AsNoTracking()
            .Where(a => (kind == null || a.Kind == kind) && (subject == null || a.Subject == subject)
                        && (clientId == null || a.ClientId == clientId) && (grantId == null || a.GrantId == grantId))
            .ToListAsync(ct).ConfigureAwait(false), cancellationToken);

    public Task SaveAsync(ProviderArtifact artifact, CancellationToken cancellationToken = default)
        => _database.RunAsync(async (db, ct) =>
        {
            var existing = await db.Set<ProviderArtifact>().FindAsync([artifact.Id], ct).ConfigureAwait(false);
            if (existing is null)
                db.Add(artifact);
            else
                db.Entry(existing).CurrentValues.SetValues(artifact);
        }, cancellationToken);

    // The primary key decides: of racing inserts with one id, the others fail. A failure while the id is still free is
    // something else, so it is thrown.
    public async Task<bool> TryAddAsync(ProviderArtifact artifact, CancellationToken cancellationToken = default)
    {
        try
        {
            await _database.RunAsync((db, _) => { db.Add(artifact); return Task.CompletedTask; }, cancellationToken).ConfigureAwait(false);
            return true;
        }
        catch (DbUpdateException)
        {
            if (await FindAsync(artifact.Id, cancellationToken).ConfigureAwait(false) is not null)
                return false;
            throw;
        }
    }

    // One UPDATE with the status in its WHERE: of two racing requests, only one changes the row.
    public Task<bool> TryConsumeAsync(string id, DateTimeOffset at, CancellationToken cancellationToken = default)
        => _database.RunAsync(async (db, ct) => await db.Set<ProviderArtifact>()
            .Where(a => a.Id == id && a.Status == ArtifactStatuses.Valid)
            .ExecuteUpdateAsync(s => s.SetProperty(a => a.Status, ArtifactStatuses.Redeemed).SetProperty(a => a.ConsumedAt, at), ct)
            .ConfigureAwait(false) == 1, cancellationToken);

    public Task<int> RevokeGrantAsync(string grantId, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, ct) => db.Set<ProviderArtifact>()
            .Where(a => (a.GrantId == grantId || a.Id == grantId) && a.Status != ArtifactStatuses.Revoked)
            .ExecuteUpdateAsync(s => s.SetProperty(a => a.Status, ArtifactStatuses.Revoked), ct), cancellationToken);

    public Task DeleteAsync(string id, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, ct) => db.Set<ProviderArtifact>().Where(a => a.Id == id).ExecuteDeleteAsync(ct), cancellationToken);

    // One DELETE in the database, nothing loaded. SQLite can't compare DateTimeOffset in a LINQ query, so the filter is
    // raw SQL with the date as a parameter.
    public Task<int> PruneAsync(DateTimeOffset before, CancellationToken cancellationToken = default)
        => _database.RunAsync((db, ct) =>
        {
            var entity = db.Model.FindEntityType(typeof(ProviderArtifact))
                ?? throw new InvalidOperationException("ProviderArtifact is not mapped on this DbContext. Call modelBuilder.AddTarsIdentityProvider() in OnModelCreating.");
            var sql = db.GetService<ISqlGenerationHelper>();
            return db.Database.ExecuteSqlRawAsync(
                $"DELETE FROM {sql.DelimitIdentifier(entity.GetTableName()!, entity.GetSchema())} WHERE {sql.DelimitIdentifier("expires_at")} < {{0}}", [before], ct);
        }, cancellationToken);

    private Task<ProviderArtifact?> FirstAsync(System.Linq.Expressions.Expression<Func<ProviderArtifact, bool>> filter, CancellationToken cancellationToken)
        => _database.RunAsync((db, ct) => db.Set<ProviderArtifact>().AsNoTracking().FirstOrDefaultAsync(filter, ct), cancellationToken);
}
