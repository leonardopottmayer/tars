using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Routing;

namespace Pottmayer.Tars.Messaging.Tests.Unit.Conformance;

[IntegrationEventName("identity.password-reset")]
internal sealed record ConformanceBroadcast(Guid EventId, DateTimeOffset OccurredAt) : IIntegrationEvent;

[IntegrationEventName("inbound.interaction")]
internal sealed record ConformanceKeyed(Guid EventId, DateTimeOffset OccurredAt, string RoutingKeySuffix)
    : IIntegrationEvent, IRoutedIntegrationEvent;

/// <summary>spec/conformance/event-names.json and routing-keys.json.</summary>
public class EventConformanceTests
{
    public static TheoryData<string> Names => ConformanceVectors.Cases("event-names.json");
    public static TheoryData<string> RoutingKeys => ConformanceVectors.Cases("routing-keys.json");

    [Theory]
    [MemberData(nameof(Names))]
    public void Event_names_are_validated_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;

        IntegrationEventNaming.IsValidName(c.GetProperty("name").GetString())
            .Should().Be(c.GetProperty("valid").GetBoolean(), json);
    }

    [Theory]
    [MemberData(nameof(RoutingKeys))]
    public void Routing_keys_are_built_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var name = c.GetProperty("name").GetString();
        var suffix = c.GetProperty("suffix");

        IIntegrationEvent @event = suffix.ValueKind == JsonValueKind.Null
            ? new ConformanceBroadcast(Guid.NewGuid(), DateTimeOffset.UtcNow)
            : new ConformanceKeyed(Guid.NewGuid(), DateTimeOffset.UtcNow, suffix.GetString()!);
        IntegrationEventNaming.For(@event.GetType()).Should().Be(name, "the test event must carry the vector's name");

        var resolve = () => new DefaultIntegrationEventRouter().Resolve(@event);

        if (c.TryGetProperty("error", out var error) && error.GetBoolean())
        {
            resolve.Should().Throw<InvalidOperationException>(json);
            return;
        }

        // A broadcast event has no routing key of its own: the broker publishes it under its name.
        var route = resolve();
        (route.RoutingKey ?? route.Destination).Should().Be(c.GetProperty("key").GetString(), json);
    }
}
