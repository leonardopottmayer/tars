using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Pottmayer.Tars.Messaging.Broker.Formats;

namespace Pottmayer.Tars.Messaging.Tests.Unit.Conformance;

/// <summary>spec/conformance/event-envelopes.json, for the Tars envelope and CloudEvents.</summary>
public class EnvelopeConformanceTests
{
    public static TheoryData<string> Cases => ConformanceVectors.Cases("event-envelopes.json");

    [Theory]
    [MemberData(nameof(Cases))]
    public void The_tars_envelope_is_written_and_read_as_the_spec_says(string json)
        => Check(json, new TarsEnvelopeFormat(), "tars");

    [Theory]
    [MemberData(nameof(Cases))]
    public void CloudEvents_are_written_and_read_as_the_spec_says(string json)
        => Check(json, new CloudEventsFormat(), "cloudevents");

    [Fact]
    public void CloudEvents_refuses_a_header_that_is_not_an_extension_name()
    {
        var envelope = new IntegrationEventEnvelope(
            Guid.NewGuid(), "orders.order-placed", 1, DateTimeOffset.UtcNow, "app/orders", null, null,
            "orders.order-placed", new Dictionary<string, string> { ["x-trace"] = "1" }, JsonDocument.Parse("{}").RootElement);

        var write = () => new CloudEventsFormat().Write(envelope);

        write.Should().Throw<InvalidOperationException>().WithMessage("*x-trace*");
    }

    private static void Check(string json, IIntegrationEventFormat format, string member)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var expected = c.GetProperty(member);
        var envelope = EnvelopeOf(c.GetProperty("event"));

        var written = JsonNode.Parse(format.Write(envelope))!;
        Normalize(written).ToJsonString().Should().Be(Normalize(JsonNode.Parse(expected.GetRawText())!).ToJsonString(), c.GetProperty("title").GetString());

        var read = format.Read(JsonSerializer.SerializeToUtf8Bytes(expected));
        read.Should().BeEquivalentTo(envelope, o => o.Excluding(e => e.Data));
        JsonNode.DeepEquals(JsonNode.Parse(read.Data.GetRawText()), JsonNode.Parse(envelope.Data.GetRawText())).Should().BeTrue();
    }

    private static IntegrationEventEnvelope EnvelopeOf(JsonElement e) => new(
        e.GetProperty("id").GetGuid(),
        e.GetProperty("name").GetString()!,
        e.GetProperty("version").GetInt32(),
        e.GetProperty("occurredAt").GetDateTimeOffset(),
        e.GetProperty("source").GetString(),
        e.GetProperty("correlationId").GetString(),
        e.GetProperty("tenantKey").GetString(),
        e.GetProperty("routingKey").GetString(),
        e.GetProperty("headers").Deserialize<Dictionary<string, string>>()!,
        e.GetProperty("data").Clone());

    // Member order does not matter, and times compare by instant (the spec writes them in RFC 3339,
    // where "18:31:05.250Z" and "18:31:05.25Z" are the same instant).
    private static JsonNode Normalize(JsonNode node)
    {
        if (node is not JsonObject obj)
            return node.DeepClone();

        var sorted = new JsonObject();
        foreach (var (name, value) in obj.OrderBy(p => p.Key, StringComparer.Ordinal))
        {
            sorted[name] = name is "time" or "occurredAt" && value is JsonValue v && v.TryGetValue<string>(out var text)
                ? DateTimeOffset.Parse(text, System.Globalization.CultureInfo.InvariantCulture).UtcTicks
                : value is null ? null : Normalize(value);
        }

        return sorted;
    }
}
