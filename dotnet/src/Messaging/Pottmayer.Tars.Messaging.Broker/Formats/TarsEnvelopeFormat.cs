using System.Text.Json;
using System.Text.Json.Serialization;
using Pottmayer.Tars.Core.Primitives.Json;

namespace Pottmayer.Tars.Messaging.Broker.Formats;

/// <summary>The Tars envelope (<c>application/vnd.tars.event+json</c>), the default wire format.</summary>
public sealed class TarsEnvelopeFormat : IIntegrationEventFormat
{
    private static readonly JsonSerializerOptions Json = TarsJson.Apply(new JsonSerializerOptions(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    });

    /// <inheritdoc />
    public string ContentType => IntegrationEventContentTypes.Tars;

    /// <inheritdoc />
    public byte[] Write(IntegrationEventEnvelope envelope)
    {
        ArgumentNullException.ThrowIfNull(envelope);
        return JsonSerializer.SerializeToUtf8Bytes(new Wire(
            envelope.Id, envelope.Name, envelope.Version, envelope.OccurredAt, envelope.Source,
            envelope.CorrelationId, envelope.TenantKey, envelope.RoutingKey, envelope.Headers, envelope.Data), Json);
    }

    /// <inheritdoc />
    public IntegrationEventEnvelope Read(ReadOnlySpan<byte> body)
    {
        var wire = JsonSerializer.Deserialize<Wire>(body, Json)
            ?? throw new JsonException("The Tars envelope is null.");

        if (wire.Id == Guid.Empty || string.IsNullOrEmpty(wire.Name) || wire.Version < 1 || wire.Data.ValueKind == JsonValueKind.Undefined)
            throw new JsonException("The Tars envelope needs id, name, version and data.");

        return new IntegrationEventEnvelope(
            wire.Id, wire.Name, wire.Version, wire.OccurredAt, wire.Source, wire.CorrelationId, wire.TenantKey,
            wire.RoutingKey, wire.Headers ?? new Dictionary<string, string>(), wire.Data);
    }

    private sealed record Wire(
        Guid Id,
        string Name,
        int Version,
        DateTimeOffset OccurredAt,
        string? Source,
        string? CorrelationId,
        string? TenantKey,
        string? RoutingKey,
        IReadOnlyDictionary<string, string>? Headers,
        JsonElement Data);
}
