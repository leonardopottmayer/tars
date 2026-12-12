using MassTransit;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Formats;
using Pottmayer.Tars.Messaging.Broker.Routing;
using Pottmayer.Tars.Messaging.MassTransit.Formats;

namespace Pottmayer.Tars.Messaging.MassTransit;

/// <summary>
/// Publishes through MassTransit. Producers keep calling <see cref="IIntegrationEventBus"/> and never
/// learn which framework or broker is underneath.
/// </summary>
/// <param name="publishEndpoint">The MassTransit publish endpoint.</param>
/// <param name="router">The integration event router.</param>
/// <param name="routeAppliers">Transport-specific publish route appliers.</param>
/// <param name="formats">The wire format of each event.</param>
public sealed class MassTransitIntegrationEventBus(
    IPublishEndpoint publishEndpoint,
    IIntegrationEventRouter router,
    IEnumerable<IPublishRouteApplier> routeAppliers,
    IntegrationEventFormats formats)
    : IIntegrationEventBus
{
    private readonly IPublishRouteApplier[] _routeAppliers = [.. routeAppliers];

    /// <inheritdoc />
    public Task PublishAsync(IIntegrationEvent @event, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(@event);

        var route = router.Resolve(@event);

        var pipe = Pipe.Execute<PublishContext>(context =>
        {
            MassTransitEventFormats.ApplyHeaders(context, @event, route);
            MassTransitEventFormats.ApplyFormat(context, @event, formats);

            foreach (var applier in _routeAppliers)
                applier.Apply(context, route);
        });

        // Publishing by runtime type, because the caller holds the interface.
        return publishEndpoint.Publish(@event, @event.GetType(), pipe, cancellationToken);
    }
}
