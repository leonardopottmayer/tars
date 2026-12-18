using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>
/// <see cref="IWebhookPublisher"/> over the ambient unit of work: it stages one <see cref="WebhookMessage"/> per
/// enabled endpoint that subscribes to the event, saved with the change that caused it. Publishing outside a unit of
/// work fails, since a message written apart from its change could go out for a change that rolled back.
/// </summary>
public sealed class EntityFrameworkWebhookPublisher(
    IDataContextAccessor accessor,
    IWebhookPayloadSerializer serializer,
    TimeProvider time) : IWebhookPublisher
{
    public async Task PublishAsync(WebhookEvent webhookEvent, string? owner = null, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(webhookEvent);
        var context = accessor.Current
            ?? throw new InvalidOperationException(
                "IWebhookPublisher.PublishAsync was called without an open unit of work. Webhooks are recorded in the " +
                "transaction of the change that caused them: publish from inside IUnitOfWorkFactory.ExecuteAsync.");

        // ponytail: subscriptions are filtered in memory; an index on the types when an owner has thousands of endpoints.
        var endpoints = (await context.AcquireRepository<IWebhookEndpointRepository>().ListAsync(owner, cancellationToken).ConfigureAwait(false))
            .Where(e => e.IsEnabled && e.Subscribes(webhookEvent.Type))
            .ToList();
        if (endpoints.Count == 0)
            return;

        var body = serializer.Serialize(webhookEvent);
        var now = time.GetUtcNow();
        var messages = context.AcquireRepository<IWebhookMessageRepository>();
        foreach (var endpoint in endpoints)
            await messages.AddAsync(WebhookMessage.Create(endpoint.Id, webhookEvent.Id, webhookEvent.Type, body, now), cancellationToken).ConfigureAwait(false);
    }
}
