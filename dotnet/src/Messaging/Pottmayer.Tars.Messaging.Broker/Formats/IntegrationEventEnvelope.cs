using System.Text.Json;

namespace Pottmayer.Tars.Messaging.Broker.Formats;

/// <summary>
/// An event as every wire format carries it (<c>spec/events.md</c>): identity, name, version, time,
/// publisher, correlation, tenant, routing key, headers and the payload.
/// </summary>
/// <param name="Id">The event id, generated once when the fact happened.</param>
/// <param name="Name">The event name (<c>orders.order-placed</c>).</param>
/// <param name="Version">The payload version, starting at 1.</param>
/// <param name="OccurredAt">When the fact happened.</param>
/// <param name="Source">The publisher, <c>{application}/{area}</c>.</param>
/// <param name="CorrelationId">The correlation id, when there is one.</param>
/// <param name="TenantKey">The tenant, when the event belongs to one.</param>
/// <param name="RoutingKey">The routing key: the name for a broadcast event, <c>{name}.{suffix}</c> for a keyed one.</param>
/// <param name="Headers">Any other header.</param>
/// <param name="Data">The payload, without the id and the occurred-at time.</param>
public sealed record IntegrationEventEnvelope(
    Guid Id,
    string Name,
    int Version,
    DateTimeOffset OccurredAt,
    string? Source,
    string? CorrelationId,
    string? TenantKey,
    string? RoutingKey,
    IReadOnlyDictionary<string, string> Headers,
    JsonElement Data);
