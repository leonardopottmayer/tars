using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Schema;
using System.Text.Json.Serialization.Metadata;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Formats;

namespace Pottmayer.Tars.Messaging.Broker.AsyncApi;

/// <summary>
/// The AsyncAPI 3.0 document of a service's integration events, the same one the Node <c>asyncApi()</c> writes: a
/// channel per event (an <see cref="IRoutedIntegrationEvent"/> takes the routing suffix as the <c>{suffix}</c>
/// parameter), its message as the event's wire format writes it, with the payload's JSON Schema, and a <c>send</c> or
/// <c>receive</c> operation per event published or consumed.
/// </summary>
public static class IntegrationEventAsyncApi
{
    /// <summary>Builds the document. Serve it as JSON next to the OpenAPI document.</summary>
    /// <param name="title">The service's name.</param>
    /// <param name="version">The version of the service's API.</param>
    /// <param name="publishes">The event types this service publishes.</param>
    /// <param name="consumes">The event types this service consumes.</param>
    /// <param name="formats">
    /// The application's format configuration (default format, per-event formats, JSON options); the defaults when
    /// omitted: the Tars envelope and the Tars JSON conventions.
    /// </param>
    public static JsonObject Document(
        string title,
        string version,
        IEnumerable<Type> publishes,
        IEnumerable<Type> consumes,
        IntegrationEventFormatConfiguration? formats = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(title);
        ArgumentException.ThrowIfNullOrWhiteSpace(version);
        ArgumentNullException.ThrowIfNull(publishes);
        ArgumentNullException.ThrowIfNull(consumes);
        formats ??= new IntegrationEventFormatConfiguration();

        var channels = new JsonObject();
        var operations = new JsonObject();
        void Add(IEnumerable<Type> types, string action)
        {
            foreach (var type in types)
            {
                var name = IntegrationEventNaming.For(type);
                if (!channels.ContainsKey(name))
                    channels[name] = Channel(type, name, formats);
                operations[$"{action}.{name}"] = new JsonObject
                {
                    ["action"] = action,
                    ["channel"] = new JsonObject { ["$ref"] = $"#/channels/{name}" },
                };
            }
        }
        Add(publishes, "send");
        Add(consumes, "receive");

        return new JsonObject
        {
            ["asyncapi"] = "3.0.0",
            ["info"] = new JsonObject { ["title"] = title, ["version"] = version },
            ["defaultContentType"] = "application/json",
            ["channels"] = channels,
            ["operations"] = operations,
        };
    }

    private static JsonObject Channel(Type type, string name, IntegrationEventFormatConfiguration formats)
    {
        var keyed = typeof(IRoutedIntegrationEvent).IsAssignableFrom(type);
        var contentType = formats.EventFormats.TryGetValue(type, out var own) ? own : formats.DefaultFormat;
        var channel = new JsonObject { ["address"] = keyed ? $"{name}.{{suffix}}" : name };
        if (keyed)
            channel["parameters"] = new JsonObject
            {
                ["suffix"] = new JsonObject { ["description"] = "Who the event is for: the routing key suffix." },
            };
        channel["messages"] = new JsonObject
        {
            [name] = new JsonObject
            {
                ["name"] = name,
                ["title"] = $"{name} v{IntegrationEventNaming.VersionFor(type)}",
                ["contentType"] = contentType,
                ["payload"] = Envelope(contentType, name, IntegrationEventNaming.VersionFor(type), Payload(type, formats.Json)),
            },
        };
        return channel;
    }

    // The envelope each shipped format writes (spec/events.md, "Wire formats"), around the event's payload.
    private static JsonNode Envelope(string contentType, string name, int version, JsonNode data)
    {
        static JsonObject Str(string? format = null) =>
            format is null ? new JsonObject { ["type"] = "string" } : new JsonObject { ["type"] = "string", ["format"] = format };
        static JsonObject Const(JsonNode value) => new() { ["const"] = value };
        static JsonArray Required(params string[] names) => new([.. names.Select(n => (JsonNode)n)]);

        return contentType switch
        {
            IntegrationEventContentTypes.CloudEvents => new JsonObject
            {
                ["type"] = "object",
                ["required"] = Required("specversion", "id", "type", "source", "time", "eventversion", "data"),
                ["properties"] = new JsonObject
                {
                    ["specversion"] = Const("1.0"),
                    ["id"] = Str("uuid"),
                    ["type"] = Const(name),
                    ["source"] = Str(),
                    ["time"] = Str("date-time"),
                    ["datacontenttype"] = Const("application/json"),
                    ["eventversion"] = Const(version),
                    ["correlationid"] = Str(),
                    ["tenantkey"] = Str(),
                    ["routingkey"] = Str(),
                    ["data"] = data,
                },
            },
            IntegrationEventContentTypes.Tars => new JsonObject
            {
                ["type"] = "object",
                ["required"] = Required("id", "name", "version", "occurredAt", "data"),
                ["properties"] = new JsonObject
                {
                    ["id"] = Str("uuid"),
                    ["name"] = Const(name),
                    ["version"] = Const(version),
                    ["occurredAt"] = Str("date-time"),
                    ["source"] = Str(),
                    ["correlationId"] = Str(),
                    ["tenantKey"] = Str(),
                    ["routingKey"] = Str(),
                    ["headers"] = new JsonObject { ["type"] = "object", ["additionalProperties"] = Str() },
                    ["data"] = data,
                },
            },
            _ => data,
        };
    }

    // The event's JSON Schema without EventId and OccurredAt, which travel in the envelope, not in the payload.
    private static JsonNode Payload(Type type, JsonSerializerOptions json)
    {
        // The exporter needs a resolver; options built for serialization often leave it to the serializer's default.
        var options = json.TypeInfoResolver is null ? new JsonSerializerOptions(json) { TypeInfoResolver = new DefaultJsonTypeInfoResolver() } : json;
        var schema = options.GetJsonSchemaAsNode(type, new JsonSchemaExporterOptions { TransformSchemaNode = Conventions });
        if (schema is not JsonObject root)
            return schema;
        root.Remove("$schema");
        var eventId = json.PropertyNamingPolicy?.ConvertName(nameof(IIntegrationEvent.EventId)) ?? nameof(IIntegrationEvent.EventId);
        var occurredAt = json.PropertyNamingPolicy?.ConvertName(nameof(IIntegrationEvent.OccurredAt)) ?? nameof(IIntegrationEvent.OccurredAt);
        if (root["properties"] is JsonObject properties)
        {
            properties.Remove(eventId);
            properties.Remove(occurredAt);
        }
        if (root["required"] is JsonArray required)
            foreach (var item in required.Where(n => n?.GetValue<string>() is { } s && (s == eventId || s == occurredAt)).ToList())
                required.Remove(item);
        return root;
    }

    // The types the Tars JSON conventions write as strings (spec/json.md): their converters hide the shape.
    private static JsonNode Conventions(JsonSchemaExporterContext context, JsonNode schema)
    {
        var declared = context.TypeInfo.Type;
        var type = Nullable.GetUnderlyingType(declared) ?? declared;
        var nullable = declared != type;
        JsonNode AsString(string? format, string? pattern)
        {
            var node = new JsonObject { ["type"] = nullable ? new JsonArray("string", "null") : "string" };
            if (format is not null) node["format"] = format;
            if (pattern is not null) node["pattern"] = pattern;
            return node;
        }

        if (type == typeof(decimal)) return AsString(null, @"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$");
        if (type == typeof(long)) return AsString("int64", @"^-?(0|[1-9][0-9]*)$");
        if (type == typeof(TimeSpan)) return AsString("duration", null);
        if (type == typeof(DateTimeOffset)) return AsString("date-time", null);
        return schema;
    }
}
