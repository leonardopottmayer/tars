using Microsoft.EntityFrameworkCore;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Data.Abstractions.Repositories;
using Pottmayer.Tars.Data.Relational.Repositories;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>The webhook endpoints, in the ambient unit of work.</summary>
public interface IWebhookEndpointRepository : IRepository<WebhookEndpoint>
{
    /// <summary>Stages a new endpoint; saved when the unit of work commits.</summary>
    Task AddAsync(WebhookEndpoint endpoint, CancellationToken cancellationToken = default);

    /// <summary>The endpoint, change-tracked, or null.</summary>
    Task<WebhookEndpoint?> FindAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>The endpoints of <paramref name="owner"/> (those without an owner when null).</summary>
    Task<IReadOnlyList<WebhookEndpoint>> ListAsync(string? owner = null, CancellationToken cancellationToken = default);

    /// <summary>Deletes the endpoint and its messages.</summary>
    void Remove(WebhookEndpoint endpoint);
}

/// <summary>The webhook messages, in the ambient unit of work.</summary>
public interface IWebhookMessageRepository : IRepository<WebhookMessage>
{
    /// <summary>The message, change-tracked, or null.</summary>
    Task<WebhookMessage?> FindAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>The messages to an endpoint, newest first.</summary>
    Task<IReadOnlyList<WebhookMessage>> ListAsync(Guid endpointId, int take = 50, CancellationToken cancellationToken = default);

    /// <summary>Stages a new message; saved when the unit of work commits.</summary>
    Task AddAsync(WebhookMessage message, CancellationToken cancellationToken = default);

    /// <summary>
    /// Claims up to <paramref name="batchSize"/> due messages, skipping those another dispatcher holds, and hides them
    /// until <paramref name="leaseUntil"/>, in a short transaction of its own.
    /// </summary>
    Task<IReadOnlyList<WebhookDelivery>> LeaseDueAsync(DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize, CancellationToken cancellationToken = default);

    /// <summary>Applies attempt results to the messages and their endpoints; saved when the unit of work commits.</summary>
    Task RecordAsync(IReadOnlyList<WebhookDeliveryResult> results, CancellationToken cancellationToken = default);

    /// <summary>
    /// Stages the deletion of up to <paramref name="batchSize"/> messages delivered before <paramref name="deliveredBefore"/>,
    /// oldest recorded first; deleted when the unit of work commits. Returns how many.
    /// </summary>
    Task<int> PurgeDeliveredAsync(DateTimeOffset deliveredBefore, int batchSize, CancellationToken cancellationToken = default);
}

internal sealed class WebhookEndpointRepository(IDataContextAccessor accessor) : RepositoryBase(accessor), IWebhookEndpointRepository
{
    private DbSet<WebhookEndpoint> Set => DbContext.Set<WebhookEndpoint>();

    public async Task AddAsync(WebhookEndpoint endpoint, CancellationToken cancellationToken = default)
        => await Set.AddAsync(endpoint, cancellationToken).ConfigureAwait(false);

    public Task<WebhookEndpoint?> FindAsync(Guid id, CancellationToken cancellationToken = default)
        => Set.FirstOrDefaultAsync(e => e.Id == id, cancellationToken);

    // Sorted in memory: SQLite can't order by DateTimeOffset, and an owner has few endpoints.
    public async Task<IReadOnlyList<WebhookEndpoint>> ListAsync(string? owner = null, CancellationToken cancellationToken = default)
        => (await Set.Where(e => e.Owner == owner).ToListAsync(cancellationToken).ConfigureAwait(false)).OrderBy(e => e.CreatedAt).ToList();

    public void Remove(WebhookEndpoint endpoint) => Set.Remove(endpoint);
}

internal sealed class WebhookMessageRepository(IDataContextAccessor accessor, IOutboxDialectResolver? dialects = null)
    : RepositoryBase(accessor), IWebhookMessageRepository
{
    private DbSet<WebhookMessage> Set => DbContext.Set<WebhookMessage>();

    public Task<WebhookMessage?> FindAsync(Guid id, CancellationToken cancellationToken = default)
        => Set.FirstOrDefaultAsync(m => m.Id == id, cancellationToken);

    public async Task<IReadOnlyList<WebhookMessage>> ListAsync(Guid endpointId, int take = 50, CancellationToken cancellationToken = default)
        => await Set.Where(m => m.EndpointId == endpointId).OrderByDescending(m => m.Id).Take(take)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

    public async Task AddAsync(WebhookMessage message, CancellationToken cancellationToken = default)
        => await Set.AddAsync(message, cancellationToken).ConfigureAwait(false);

    public Task<IReadOnlyList<WebhookDelivery>> LeaseDueAsync(DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize, CancellationToken cancellationToken = default)
        => WebhookLease.ClaimAsync(DbContext, Dialect(), now, leaseUntil, batchSize, cancellationToken);

    public Task RecordAsync(IReadOnlyList<WebhookDeliveryResult> results, CancellationToken cancellationToken = default)
        => WebhookLease.RecordAsync(DbContext, results, cancellationToken);

    public Task<int> PurgeDeliveredAsync(DateTimeOffset deliveredBefore, int batchSize, CancellationToken cancellationToken = default)
        => WebhookLease.PurgeAsync(DbContext, deliveredBefore, batchSize, cancellationToken);

    private IOutboxDialect Dialect()
    {
        var provider = DbContext.Database.ProviderName;
        return dialects?.Resolve(provider) ?? OutboxDialects.For(provider)
            ?? throw new NotSupportedException(
                $"The webhook dispatcher has no dialect for the EF Core provider '{provider}'. Tars knows PostgreSQL, SQL Server, " +
                $"MySQL, SQLite and Oracle; for another database, register an {nameof(IOutboxDialectResolver)} that returns one.");
    }
}
