using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Data.Abstractions.UnitOfWork;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>
/// <see cref="IWebhookDeliveryStore"/> over the webhook tables of one database: each call runs its own short unit of
/// work, so nothing is held open while webhooks are sent.
/// </summary>
public sealed class EntityFrameworkWebhookDeliveryStore(IServiceScopeFactory scopes, string databaseKey) : IWebhookDeliveryStore
{
    public async Task<IReadOnlyList<WebhookDelivery>> LeaseDueAsync(
        DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize, CancellationToken cancellationToken = default)
    {
        using var scope = scopes.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<IUnitOfWorkFactory>().ExecuteAsync(databaseKey, (context, token) =>
            context.AcquireRepository<IWebhookMessageRepository>().LeaseDueAsync(now, leaseUntil, batchSize, token),
            new UnitOfWorkOptions { CommitOnSuccess = false }, cancellationToken).ConfigureAwait(false);
    }

    public async Task RecordAsync(IReadOnlyList<WebhookDeliveryResult> results, CancellationToken cancellationToken = default)
    {
        if (results.Count == 0)
            return;
        using var scope = scopes.CreateScope();
        await scope.ServiceProvider.GetRequiredService<IUnitOfWorkFactory>().ExecuteAsync(databaseKey, (context, token) =>
            context.AcquireRepository<IWebhookMessageRepository>().RecordAsync(results, token), cancellationToken: cancellationToken).ConfigureAwait(false);
    }

    public async Task<int> PurgeAsync(DateTimeOffset deliveredBefore, int batchSize, CancellationToken cancellationToken = default)
    {
        using var scope = scopes.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<IUnitOfWorkFactory>().ExecuteAsync(databaseKey, (context, token) =>
            context.AcquireRepository<IWebhookMessageRepository>().PurgeDeliveredAsync(deliveredBefore, batchSize, token),
            cancellationToken: cancellationToken).ConfigureAwait(false);
    }
}
