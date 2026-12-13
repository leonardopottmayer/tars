using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;

/// <summary>
/// The relay's claim, on any database with a dialect: in one short transaction, lock a batch of due rows (skipping
/// rows another relay holds), push their next attempt past the lease window, and commit. EF Core reads and writes
/// the rows, so each provider maps the columns its own way.
/// </summary>
internal static class OutboxLease
{
    public static async Task<IReadOnlyList<LeasedOutboxMessage>> ClaimAsync(
        DbContext db, IOutboxDialect dialect, DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize,
        CancellationToken cancellationToken)
    {
        if (batchSize <= 0)
            return [];

        var entity = db.Model.FindEntityType(typeof(OutboxMessage))
            ?? throw new InvalidOperationException(
                $"{nameof(OutboxMessage)} is not mapped on this DbContext. Call modelBuilder.AddTarsOutbox(...) in OnModelCreating.");
        var sql = db.GetService<ISqlGenerationHelper>();
        string Column(string name) => sql.DelimitIdentifier(name);
        var table = sql.DelimitIdentifier(entity.GetTableName()!, entity.GetSchema());

        var select = dialect.SelectAndLock(
            table,
            Column(OutboxStorage.IdColumn),
            $"{Column(OutboxStorage.StatusColumn)} = {(short)OutboxMessageStatus.Pending} " +
            $"AND {Column(OutboxStorage.NextAttemptAtColumn)} IS NOT NULL AND {Column(OutboxStorage.NextAttemptAtColumn)} <= {{0}}",
            $"{Column(OutboxStorage.NextAttemptAtColumn)}, {Column(OutboxStorage.IdColumn)}",
            batchSize);

        var owned = db.Database.CurrentTransaction is null
            ? await db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
            : null;
        try
        {
            var due = await db.Set<OutboxMessage>().FromSqlRaw(select, now).ToListAsync(cancellationToken).ConfigureAwait(false);
            foreach (var message in due)
                message.Lease(leaseUntil);
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            if (owned is not null)
                await owned.CommitAsync(cancellationToken).ConfigureAwait(false);

            // Snapshots: the relay records outcomes later, on rows it reloads.
            foreach (var message in due)
                db.Entry(message).State = EntityState.Detached;
            return due.Select(m => new LeasedOutboxMessage(m.Id, m.EventType, m.Payload)).ToList();
        }
        finally
        {
            if (owned is not null)
                await owned.DisposeAsync().ConfigureAwait(false);
        }
    }
}
