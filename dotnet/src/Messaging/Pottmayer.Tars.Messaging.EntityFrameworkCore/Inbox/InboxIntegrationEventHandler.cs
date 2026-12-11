using Microsoft.Extensions.Logging;
using Pottmayer.Tars.Data.Abstractions.UnitOfWork;
using Pottmayer.Tars.Messaging.Abstractions;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

/// <summary>
/// Wraps a handler so each event is processed at most once by it: in one unit of work on the
/// handler's database, it checks the inbox, records the event and runs the handler. A unit of work the
/// handler opens on the same database key joins this one, so the inbox row and the handler's changes
/// commit together, or roll back together and the event is processed again on redelivery.
/// </summary>
/// <typeparam name="TIntegrationEvent">The event type.</typeparam>
public sealed class InboxIntegrationEventHandler<TIntegrationEvent>(
    IIntegrationEventHandler<TIntegrationEvent> inner,
    IUnitOfWorkFactory unitOfWork,
    string databaseKey,
    string consumer,
    TimeProvider timeProvider,
    ILogger<InboxIntegrationEventHandler<TIntegrationEvent>> logger)
    : IIntegrationEventHandler<TIntegrationEvent>
    where TIntegrationEvent : IIntegrationEvent
{
    /// <summary>The handler this one wraps.</summary>
    public IIntegrationEventHandler<TIntegrationEvent> Inner => inner;

    /// <inheritdoc />
    public Task HandleAsync(TIntegrationEvent @event, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(@event);

        return unitOfWork.ExecuteAsync(databaseKey, async (context, ct) =>
        {
            var inbox = context.AcquireRepository<IInboxRepository>();

            if (await inbox.ContainsAsync(consumer, @event.EventId, ct).ConfigureAwait(false))
            {
                logger.LogDebug("{Consumer} already processed {Event} ({EventId}); skipped.",
                    consumer, typeof(TIntegrationEvent).Name, @event.EventId);
                return;
            }

            await inbox.AddAsync(InboxMessage.Record(
                consumer, @event.EventId, IntegrationEventNaming.For(typeof(TIntegrationEvent)), timeProvider.GetUtcNow()), ct)
                .ConfigureAwait(false);

            await inner.HandleAsync(@event, ct).ConfigureAwait(false);
        }, cancellationToken: cancellationToken);
    }
}
