using MassTransit;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Formats;
using Pottmayer.Tars.Messaging.Broker.Routing;

namespace Pottmayer.Tars.Messaging.MassTransit.Formats;

/// <summary>The wire-format steps shared by every MassTransit transport.</summary>
public static class MassTransitEventFormats
{
    /// <summary>Header carrying the event version on MassTransit's own envelope.</summary>
    public const string VersionHeader = "tars-event-version";

    /// <summary>Header carrying the tenant on MassTransit's own envelope.</summary>
    public const string TenantKeyHeader = "tars-tenant-key";

    /// <summary>Header carrying the routing key on MassTransit's own envelope.</summary>
    public const string RoutingKeyHeader = "tars-routing-key";

    /// <summary>
    /// Registers a deserializer for every format the application reads, so a consumer picks the
    /// reader by <c>content-type</c>. MassTransit's own formats stay registered.
    /// </summary>
    /// <param name="cfg">The bus factory configurator.</param>
    /// <param name="services">The registration context (or any provider holding <see cref="IntegrationEventFormats"/>).</param>
    /// <returns>The same configurator.</returns>
    public static IBusFactoryConfigurator UseTarsEventFormats(this IBusFactoryConfigurator cfg, IServiceProvider services)
    {
        ArgumentNullException.ThrowIfNull(cfg);
        ArgumentNullException.ThrowIfNull(services);

        var formats = services.GetRequiredService<IntegrationEventFormats>();
        foreach (var format in formats.All)
            cfg.AddDeserializer(new MassTransitEventFormatSerializer(format, formats));

        return cfg;
    }

    /// <summary>
    /// Stamps what every format needs on an outgoing message: the event id as the message id, the
    /// spec's headers (read by MassTransit's own envelope, harmless on the others), and the event's
    /// own headers.
    /// </summary>
    public static void ApplyHeaders(SendContext context, IIntegrationEvent @event, IntegrationEventRoute route)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(@event);
        ArgumentNullException.ThrowIfNull(route);

        context.MessageId = @event.EventId;

        // Headers travel on every broker, whether or not it can route by them.
        foreach (var (name, value) in route.Headers)
            context.Headers.Set(name, value);

        context.Headers.Set(VersionHeader, IntegrationEventNaming.VersionFor(@event.GetType()));
        context.Headers.Set(RoutingKeyHeader, route.RoutingKey ?? route.Destination);

        if (route.Headers.TryGetValue(IntegrationEventHeaders.TenantKey, out var tenant))
            context.Headers.Set(TenantKeyHeader, tenant);

        if (route.Headers.TryGetValue(IntegrationEventHeaders.CorrelationId, out var correlation)
            && Guid.TryParse(correlation, out var correlationId))
            context.CorrelationId = correlationId;
    }

    /// <summary>
    /// Switches an outgoing message to the event's configured format. MassTransit's own format keeps
    /// the bus serializer.
    /// </summary>
    public static void ApplyFormat(SendContext context, IIntegrationEvent @event, IntegrationEventFormats formats)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(@event);
        ArgumentNullException.ThrowIfNull(formats);

        if (formats.FormatFor(@event.GetType()) is not { } format)
            return;

        var serializer = new MassTransitEventFormatSerializer(format, formats);
        context.Serializer = serializer;
        context.ContentType = serializer.ContentType;
    }
}
