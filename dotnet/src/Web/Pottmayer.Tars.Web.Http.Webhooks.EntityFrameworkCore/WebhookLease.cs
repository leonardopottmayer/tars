using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using S = Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore.WebhookStorage;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>
/// The dispatcher's claim, like the outbox relay's: in one short transaction, lock a batch of due messages (skipping
/// those another dispatcher holds, with the database's <see cref="IOutboxDialect"/>), push their next attempt past
/// the lease, and commit.
/// </summary>
internal static class WebhookLease
{
    public static async Task<IReadOnlyList<WebhookDelivery>> ClaimAsync(
        DbContext db, IOutboxDialect dialect, DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize,
        CancellationToken cancellationToken)
    {
        if (batchSize <= 0)
            return [];

        var (table, Column) = Names(db);
        var select = dialect.SelectAndLock(
            table,
            Column(S.IdColumn),
            $"{Column(S.StatusColumn)} = 'pending' AND {Column(S.NextAttemptAtColumn)} IS NOT NULL AND {Column(S.NextAttemptAtColumn)} <= {{0}}",
            $"{Column(S.NextAttemptAtColumn)}, {Column(S.IdColumn)}",
            batchSize);

        var owned = db.Database.CurrentTransaction is null
            ? await db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
            : null;
        try
        {
            var due = await db.Set<WebhookMessage>().FromSqlRaw(select, now).ToListAsync(cancellationToken).ConfigureAwait(false);
            foreach (var message in due)
                message.Lease(leaseUntil);
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            if (owned is not null)
                await owned.CommitAsync(cancellationToken).ConfigureAwait(false);

            var endpointIds = due.Select(m => m.EndpointId).Distinct().ToList();
            var endpoints = await db.Set<WebhookEndpoint>().AsNoTracking().Where(e => endpointIds.Contains(e.Id))
                .ToDictionaryAsync(e => e.Id, cancellationToken).ConfigureAwait(false);
            foreach (var message in due)
                db.Entry(message).State = EntityState.Detached;

            return due.Select(m =>
            {
                var e = endpoints[m.EndpointId];
                return new WebhookDelivery(m.Id, m.WebhookId, m.Body, m.Attempts,
                    new WebhookDeliveryEndpoint(e.Id, e.Url, e.Scheme, e.ProtectedSecret, e.KeyId, e.Algorithm, !e.IsEnabled, e.FailingSince));
            }).ToList();
        }
        finally
        {
            if (owned is not null)
                await owned.DisposeAsync().ConfigureAwait(false);
        }
    }

    /// <summary>
    /// Stages the deletion of up to <paramref name="batchSize"/> delivered messages past the cutoff, in the caller's
    /// transaction. Raw SQL, because SQLite can't compare <see cref="DateTimeOffset"/> in LINQ.
    /// </summary>
    public static async Task<int> PurgeAsync(DbContext db, DateTimeOffset deliveredBefore, int batchSize, CancellationToken cancellationToken)
    {
        if (batchSize <= 0)
            return 0;
        var (table, column) = Names(db);
        // The names come from the model; the date is a parameter.
        var select = $"SELECT * FROM {table} WHERE {column(S.StatusColumn)} = 'delivered' AND {column(S.DeliveredAtColumn)} < {{0}}";
        var stale = await db.Set<WebhookMessage>()
            .FromSqlRaw(select, deliveredBefore)
            .OrderBy(m => m.Id) // version 7: oldest first
            .Take(batchSize)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        db.Set<WebhookMessage>().RemoveRange(stale);
        return stale.Count;
    }

    // The message table and a column, delimited for the database.
    private static (string Table, Func<string, string> Column) Names(DbContext db)
    {
        var entity = db.Model.FindEntityType(typeof(WebhookMessage))
            ?? throw new InvalidOperationException("WebhookMessage is not mapped on this DbContext. Call modelBuilder.AddTarsWebhooks() in OnModelCreating.");
        var sql = db.GetService<ISqlGenerationHelper>();
        return (sql.DelimitIdentifier(entity.GetTableName()!, entity.GetSchema()), sql.DelimitIdentifier);
    }

    /// <summary>Applies a batch of results to the messages and their endpoints, in the caller's transaction.</summary>
    public static async Task RecordAsync(DbContext db, IReadOnlyList<WebhookDeliveryResult> results, CancellationToken cancellationToken)
    {
        var messageIds = results.Select(r => r.MessageId).ToList();
        var endpointIds = results.Select(r => r.EndpointId).Distinct().ToList();
        var messages = await db.Set<WebhookMessage>().Where(m => messageIds.Contains(m.Id))
            .ToDictionaryAsync(m => m.Id, cancellationToken).ConfigureAwait(false);
        var endpoints = await db.Set<WebhookEndpoint>().Where(e => endpointIds.Contains(e.Id))
            .ToDictionaryAsync(e => e.Id, cancellationToken).ConfigureAwait(false);

        // Endpoint state follows the attempts in the order they ended.
        foreach (var result in results.OrderBy(r => r.At))
        {
            messages.GetValueOrDefault(result.MessageId)?.Record(result);
            endpoints.GetValueOrDefault(result.EndpointId)?.Record(result);
        }
    }
}
