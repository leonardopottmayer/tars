using System.Text.Json;
using System.Text.RegularExpressions;

namespace Pottmayer.Tars.Messaging.Broker.Formats;

/// <summary>
/// CloudEvents 1.0 in structured mode (<c>application/cloudevents+json</c>). Version, correlation id,
/// tenant and routing key travel as the extensions <c>eventversion</c>, <c>correlationid</c>,
/// <c>tenantkey</c> and <c>routingkey</c>; every other header becomes an extension of the same name.
/// </summary>
public sealed partial class CloudEventsFormat : IIntegrationEventFormat
{
    private static readonly HashSet<string> Reserved =
    [
        "specversion", "id", "type", "source", "time", "datacontenttype", "dataschema", "subject",
        "data", "data_base64", "eventversion", "correlationid", "tenantkey", "routingkey",
    ];

    /// <inheritdoc />
    public string ContentType => IntegrationEventContentTypes.CloudEvents;

    /// <inheritdoc />
    public byte[] Write(IntegrationEventEnvelope envelope)
    {
        ArgumentNullException.ThrowIfNull(envelope);

        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("specversion", "1.0");
            writer.WriteString("id", envelope.Id);
            writer.WriteString("type", envelope.Name);
            writer.WriteString("source", envelope.Source ?? envelope.Name.Split('.')[0]);
            writer.WriteString("time", envelope.OccurredAt.UtcDateTime);
            writer.WriteString("datacontenttype", "application/json");
            writer.WriteNumber("eventversion", envelope.Version);
            WriteOptional(writer, "correlationid", envelope.CorrelationId);
            WriteOptional(writer, "tenantkey", envelope.TenantKey);
            WriteOptional(writer, "routingkey", envelope.RoutingKey);

            foreach (var (name, value) in envelope.Headers)
            {
                if (!ExtensionName().IsMatch(name) || Reserved.Contains(name))
                {
                    throw new InvalidOperationException(
                        $"The header '{name}' of '{envelope.Name}' cannot travel as a CloudEvents extension: " +
                        "extension names are lowercase letters and digits only, and cannot repeat a CloudEvents attribute.");
                }

                writer.WriteString(name, value);
            }

            writer.WritePropertyName("data");
            envelope.Data.WriteTo(writer);
            writer.WriteEndObject();
        }

        return buffer.ToArray();
    }

    /// <inheritdoc />
    public IntegrationEventEnvelope Read(ReadOnlySpan<byte> body)
    {
        using var document = JsonDocument.Parse(body.ToArray());
        var root = document.RootElement;

        if (root.ValueKind != JsonValueKind.Object || Text(root, "specversion") != "1.0")
            throw new JsonException("Not a CloudEvents 1.0 event.");

        var headers = new Dictionary<string, string>();
        foreach (var property in root.EnumerateObject())
        {
            if (!Reserved.Contains(property.Name))
                headers[property.Name] = property.Value.ValueKind == JsonValueKind.String ? property.Value.GetString()! : property.Value.GetRawText();
        }

        var version = root.TryGetProperty("eventversion", out var v)
            ? v.ValueKind == JsonValueKind.String ? int.Parse(v.GetString()!, System.Globalization.CultureInfo.InvariantCulture) : v.GetInt32()
            : 1;

        return new IntegrationEventEnvelope(
            Guid.Parse(Required(root, "id")),
            Required(root, "type"),
            version,
            root.TryGetProperty("time", out var time) ? time.GetDateTimeOffset() : throw new JsonException("The event has no 'time'."),
            Text(root, "source"),
            Text(root, "correlationid"),
            Text(root, "tenantkey"),
            Text(root, "routingkey"),
            headers,
            root.TryGetProperty("data", out var data) ? data.Clone() : throw new JsonException("The event has no 'data'."));
    }

    private static void WriteOptional(Utf8JsonWriter writer, string name, string? value)
    {
        if (value is not null)
            writer.WriteString(name, value);
    }

    private static string? Text(JsonElement root, string name)
        => root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static string Required(JsonElement root, string name)
        => Text(root, name) ?? throw new JsonException($"The event has no '{name}'.");

    [GeneratedRegex("^[a-z0-9]+$")]
    private static partial Regex ExtensionName();
}
