using System.Text.Json.Nodes;
using AwesomeAssertions;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.AsyncApi;
using Pottmayer.Tars.Messaging.Broker.Formats;

namespace Pottmayer.Tars.Messaging.Tests.Unit;

public class IntegrationEventAsyncApiTests
{
    [IntegrationEventName("orders.order-placed", Version = 2)]
    public sealed record OrderPlaced(Guid EventId, DateTimeOffset OccurredAt, Guid OrderId, decimal Total, long Sequence, DateTimeOffset? ShippedAt)
        : IIntegrationEvent;

    [IntegrationEventName("inbound.interaction")]
    public sealed record Interaction(Guid EventId, DateTimeOffset OccurredAt, string Text, string RoutingKeySuffix)
        : IIntegrationEvent, IRoutedIntegrationEvent;

    private static readonly JsonObject Doc = IntegrationEventAsyncApi.Document(
        "Orders", "1.0.0", [typeof(OrderPlaced)], [typeof(Interaction)],
        new IntegrationEventFormatConfiguration().Use<Interaction>(IntegrationEventContentTypes.CloudEvents));

    [Fact]
    public void Describes_each_event_in_its_format()
    {
        var placed = Doc["channels"]!["orders.order-placed"]!;
        placed["address"]!.GetValue<string>().Should().Be("orders.order-placed");
        var message = placed["messages"]!["orders.order-placed"]!;
        message["contentType"]!.GetValue<string>().Should().Be(IntegrationEventContentTypes.Tars);
        message["payload"]!["properties"]!["version"]!["const"]!.GetValue<int>().Should().Be(2);

        var interaction = Doc["channels"]!["inbound.interaction"]!;
        interaction["address"]!.GetValue<string>().Should().Be("inbound.interaction.{suffix}");
        interaction["parameters"]!["suffix"].Should().NotBeNull();
        var ce = interaction["messages"]!["inbound.interaction"]!;
        ce["contentType"]!.GetValue<string>().Should().Be(IntegrationEventContentTypes.CloudEvents);
        ce["payload"]!["properties"]!["type"]!["const"]!.GetValue<string>().Should().Be("inbound.interaction");

        Doc["operations"]!.ToJsonString().Should().Be(
            """{"send.orders.order-placed":{"action":"send","channel":{"$ref":"#/channels/orders.order-placed"}},"receive.inbound.interaction":{"action":"receive","channel":{"$ref":"#/channels/inbound.interaction"}}}""");
    }

    [Fact]
    public void The_payload_follows_the_JSON_conventions_without_the_envelope_members()
    {
        var data = Doc["channels"]!["orders.order-placed"]!["messages"]!["orders.order-placed"]!["payload"]!["properties"]!["data"]!;
        var properties = data["properties"]!.AsObject();

        properties.Select(p => p.Key).Should().Equal("orderId", "total", "sequence", "shippedAt");
        data["required"]!.AsArray().Select(n => n!.GetValue<string>()).Should().NotContain(["eventId", "occurredAt"]);
        properties["orderId"]!["format"]!.GetValue<string>().Should().Be("uuid");
        properties["total"]!["type"]!.GetValue<string>().Should().Be("string");
        properties["total"]!["pattern"]!.GetValue<string>().Should().Be(@"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$");
        properties["sequence"]!["format"]!.GetValue<string>().Should().Be("int64");
        properties["shippedAt"]!.ToJsonString().Should().Be("""{"type":["string","null"],"format":"date-time"}""");
    }
}
