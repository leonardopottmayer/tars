using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Registry;
using Pottmayer.Tars.Messaging.Broker.Routing;

namespace Pottmayer.Tars.Messaging.Broker.Formats;

/// <summary>
/// Turns events into envelopes and back, and picks the format of each event. The broker adapters use
/// it on both sides: the format by event type when publishing, by <c>content-type</c> when consuming.
/// </summary>
public sealed class IntegrationEventFormats
{
    private readonly IntegrationEventFormatConfiguration _configuration;
    private readonly IIntegrationEventRouter _router;
    private readonly IIntegrationEventTypeRegistry _registry;
    private readonly string _application;
    private readonly string _eventIdName;
    private readonly string _occurredAtName;

    /// <summary>Creates the service and validates the configuration.</summary>
    /// <exception cref="InvalidOperationException">A configured format is not known.</exception>
    public IntegrationEventFormats(
        IOptions<IntegrationEventFormatConfiguration> configuration,
        IIntegrationEventRouter router,
        IIntegrationEventTypeRegistry registry)
    {
        _configuration = configuration.Value;
        _router = router;
        _registry = registry;
        _application = _configuration.Application
            ?? Assembly.GetEntryAssembly()?.GetName().Name?.ToLowerInvariant()
            ?? "tars";

        var naming = Json.PropertyNamingPolicy;
        _eventIdName = naming?.ConvertName(nameof(IIntegrationEvent.EventId)) ?? nameof(IIntegrationEvent.EventId);
        _occurredAtName = naming?.ConvertName(nameof(IIntegrationEvent.OccurredAt)) ?? nameof(IIntegrationEvent.OccurredAt);

        foreach (var contentType in _configuration.EventFormats.Values.Append(_configuration.DefaultFormat))
        {
            if (!IsMassTransit(contentType) && !TryGet(contentType, out _))
            {
                throw new InvalidOperationException(
                    $"The event format '{contentType}' is not known. Use one of IntegrationEventContentTypes, " +
                    "or add the format to IntegrationEventFormatConfiguration.Formats.");
            }
        }
    }

    /// <summary>How payloads are serialized.</summary>
    public JsonSerializerOptions Json => _configuration.Json;

    /// <summary>Every format this application reads, besides MassTransit's own.</summary>
    public IReadOnlyList<IIntegrationEventFormat> All => [.. _configuration.Formats];

    /// <summary>The <c>content-type</c> an event type is published in.</summary>
    public string ContentTypeFor(Type eventType)
        => _configuration.EventFormats.TryGetValue(eventType, out var contentType) ? contentType : _configuration.DefaultFormat;

    /// <summary>
    /// The format an event type is published in, or <see langword="null"/> when it is MassTransit's
    /// own, which only MassTransit's serializer writes.
    /// </summary>
    public IIntegrationEventFormat? FormatFor(Type eventType)
    {
        var contentType = ContentTypeFor(eventType);
        return IsMassTransit(contentType) ? null : TryGet(contentType, out var format) ? format : null;
    }

    /// <summary>The format for a <c>content-type</c> (parameters such as <c>charset</c> are ignored).</summary>
    public bool TryGet(string? contentType, out IIntegrationEventFormat format)
    {
        var mediaType = contentType?.Split(';')[0].Trim();
        format = _configuration.Formats.FirstOrDefault(f => string.Equals(f.ContentType, mediaType, StringComparison.OrdinalIgnoreCase))!;
        return format is not null;
    }

    /// <summary>Builds the envelope of an event: id and time move out of the payload into the envelope.</summary>
    public IntegrationEventEnvelope ToEnvelope(IIntegrationEvent @event)
    {
        ArgumentNullException.ThrowIfNull(@event);

        var route = _router.Resolve(@event);
        var headers = new Dictionary<string, string>(route.Headers);
        headers.Remove(IntegrationEventHeaders.CorrelationId, out var correlationId);
        headers.Remove(IntegrationEventHeaders.TenantKey, out var tenantKey);

        var data = JsonSerializer.SerializeToNode(@event, @event.GetType(), Json)!.AsObject();
        data.Remove(_eventIdName);
        data.Remove(_occurredAtName);

        return new IntegrationEventEnvelope(
            @event.EventId,
            route.Destination,
            IntegrationEventNaming.VersionFor(@event.GetType()),
            @event.OccurredAt,
            $"{_application}/{route.Destination.Split('.')[0]}",
            correlationId,
            tenantKey,
            route.RoutingKey ?? route.Destination,
            headers,
            JsonSerializer.SerializeToElement(data, Json));
    }

    /// <summary>Writes an event in a format.</summary>
    public byte[] Write(IIntegrationEvent @event, IIntegrationEventFormat format)
    {
        ArgumentNullException.ThrowIfNull(format);
        return format.Write(ToEnvelope(@event));
    }

    /// <summary>The registered event type an envelope names.</summary>
    /// <exception cref="InvalidOperationException">The name is not registered.</exception>
    public Type TypeOf(IntegrationEventEnvelope envelope)
    {
        ArgumentNullException.ThrowIfNull(envelope);
        return _registry.TryResolve(envelope.Name, out var type)
            ? type
            : throw new InvalidOperationException(
                $"Received the event '{envelope.Name}', which no registered type declares. Register the assembly " +
                "that declares it with RegisterEventsFromAssembly.");
    }

    /// <summary>The payload with the envelope's id and time put back, ready to deserialize into the event type.</summary>
    public JsonElement PayloadOf(IntegrationEventEnvelope envelope)
    {
        ArgumentNullException.ThrowIfNull(envelope);

        var data = JsonSerializer.SerializeToNode(envelope.Data, Json) as JsonObject
            ?? throw new JsonException($"The payload of '{envelope.Name}' is not a JSON object.");

        data[_eventIdName] = JsonSerializer.SerializeToNode(envelope.Id, Json);
        data[_occurredAtName] = JsonSerializer.SerializeToNode(envelope.OccurredAt, Json);
        return JsonSerializer.SerializeToElement(data, Json);
    }

    /// <summary>Reads an envelope back into its event.</summary>
    public IIntegrationEvent ToEvent(IntegrationEventEnvelope envelope, Type? eventType = null)
        => (IIntegrationEvent)(PayloadOf(envelope).Deserialize(eventType ?? TypeOf(envelope), Json)
            ?? throw new JsonException($"The payload of '{envelope.Name}' deserialized to null."));

    private static bool IsMassTransit(string contentType)
        => string.Equals(contentType, IntegrationEventContentTypes.MassTransit, StringComparison.OrdinalIgnoreCase);
}
