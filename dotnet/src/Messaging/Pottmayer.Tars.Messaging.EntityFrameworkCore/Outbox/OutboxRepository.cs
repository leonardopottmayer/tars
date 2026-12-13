using Microsoft.EntityFrameworkCore;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Data.Relational.Repositories;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;

/// <summary>
/// EF Core <see cref="IOutboxRepository"/>. Extends <see cref="RepositoryBase"/> so it reads and writes
/// through exactly the same ambient <c>DataContext</c> — and therefore the same connection and
/// transaction — as every domain repository in the unit of work.
/// </summary>
internal sealed class OutboxRepository(IDataContextAccessor accessor, IOutboxDialectResolver dialects)
    : RepositoryBase(accessor), IOutboxRepository
{
    private DbSet<OutboxMessage> Set => DbContext.Set<OutboxMessage>();

    public async Task AddAsync(OutboxMessage message, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(message);
        await Set.AddAsync(message, cancellationToken).ConfigureAwait(false);
    }

    public Task<IReadOnlyList<LeasedOutboxMessage>> LeaseDueAsync(
        DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize, CancellationToken cancellationToken = default)
    {
        var provider = DbContext.Database.ProviderName;
        var dialect = dialects.Resolve(provider)
            ?? throw new NotSupportedException(
                $"The outbox relay has no dialect for the EF Core provider '{provider}'. Tars knows PostgreSQL, SQL Server, " +
                $"MySQL, SQLite and Oracle; for another database, implement {nameof(IOutboxDialect)} and register an " +
                $"{nameof(IOutboxDialectResolver)} that returns it.");
        return OutboxLease.ClaimAsync(DbContext, dialect, now, leaseUntil, batchSize, cancellationToken);
    }

    public async Task<IReadOnlyList<OutboxMessage>> GetByIdsAsync(
        IReadOnlyCollection<Guid> ids, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(ids);
        if (ids.Count == 0)
            return [];

        return await Set
            .Where(m => ids.Contains(m.Id))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    public async Task<int> PurgeDispatchedAsync(
        DateTimeOffset olderThan, int batchSize, CancellationToken cancellationToken = default)
    {
        if (batchSize <= 0)
            return 0;

        var stale = await Set
            .Where(m => m.Status == OutboxMessageStatus.Dispatched
                     && m.ProcessedAt != null
                     && m.ProcessedAt < olderThan)
            .OrderBy(m => m.ProcessedAt)
            .Take(batchSize)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (stale.Count > 0)
            Set.RemoveRange(stale);

        return stale.Count;
    }
}
