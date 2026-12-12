using System.Text;
using System.Text.Json;
using AwesomeAssertions;
using Confluent.Kafka;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Formats;
using Pottmayer.Tars.Messaging.Broker.Registry;
using Pottmayer.Tars.Messaging.Broker.Routing;
using Pottmayer.Tars.Messaging.MassTransit.Kafka.Formats;

namespace Pottmayer.Tars.Messaging.Tests.Unit;

[IntegrationEventName("orders.order-placed", Version = 2)]
internal sealed record FormatOrderPlaced(Guid EventId, DateTimeOffset OccurredAt, decimal Total, IReadOnlyDictionary<string, string> Headers)
    : IIntegrationEvent, IHeaderedIntegrationEvent;

public class IntegrationEventFormatsTests
{
    private static readonly Guid Id = Guid.Parse("0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e");
    private static readonly DateTimeOffset At = new(2026, 12, 11, 18, 30, 0, TimeSpan.Zero);

    private static IntegrationEventFormats Formats(Action<IntegrationEventFormatConfiguration>? configure = null)
    {
        var configuration = new IntegrationEventFormatConfiguration { Application = "pandora" };
        configure?.Invoke(configuration);
        return new IntegrationEventFormats(
            Options.Create(configuration), new DefaultIntegrationEventRouter(),
            new IntegrationEventTypeRegistry([typeof(FormatOrderPlaced)]));
    }

    private static FormatOrderPlaced Event() => new(Id, At, 149.90m, new Dictionary<string, string>
    {
        [IntegrationEventHeaders.CorrelationId] = "4bf92f3577b34da6a3ce929d0e0e4736",
        [IntegrationEventHeaders.TenantKey] = "acme",
        ["channel"] = "telegram",
    });

    [Fact]
    public void The_envelope_takes_id_time_correlation_and_tenant_out_of_the_event()
    {
        var envelope = Formats().ToEnvelope(Event());

        envelope.Id.Should().Be(Id);
        envelope.Name.Should().Be("orders.order-placed");
        envelope.Version.Should().Be(2);
        envelope.OccurredAt.Should().Be(At);
        envelope.Source.Should().Be("pandora/orders");
        envelope.CorrelationId.Should().Be("4bf92f3577b34da6a3ce929d0e0e4736");
        envelope.TenantKey.Should().Be("acme");
        envelope.RoutingKey.Should().Be("orders.order-placed");
        envelope.Headers.Should().Equal(new Dictionary<string, string> { ["channel"] = "telegram" });
        envelope.Data.TryGetProperty("eventId", out _).Should().BeFalse();
        envelope.Data.TryGetProperty("occurredAt", out _).Should().BeFalse();
        envelope.Data.GetProperty("total").GetString().Should().Be("149.90");
    }

    [Theory]
    [InlineData(IntegrationEventContentTypes.Tars)]
    [InlineData(IntegrationEventContentTypes.CloudEvents)]
    public void An_event_round_trips_through_each_format(string contentType)
    {
        var formats = Formats(f => f.DefaultFormat = contentType);
        var format = formats.FormatFor(typeof(FormatOrderPlaced))!;

        var read = (FormatOrderPlaced)formats.ToEvent(format.Read(formats.Write(Event(), format)));

        read.EventId.Should().Be(Id);
        read.OccurredAt.Should().Be(At);
        read.Total.Should().Be(149.90m);
    }

    [Fact]
    public void The_tars_envelope_is_the_default_and_an_event_can_override_it()
    {
        Formats().FormatFor(typeof(FormatOrderPlaced))!.ContentType.Should().Be(IntegrationEventContentTypes.Tars);
        Formats(f => f.Use<FormatOrderPlaced>(IntegrationEventContentTypes.CloudEvents))
            .FormatFor(typeof(FormatOrderPlaced))!.ContentType.Should().Be(IntegrationEventContentTypes.CloudEvents);
        Formats(f => f.DefaultFormat = IntegrationEventContentTypes.MassTransit)
            .FormatFor(typeof(FormatOrderPlaced)).Should().BeNull();
    }

    [Fact]
    public void An_unknown_format_fails_at_startup()
    {
        var create = () => Formats(f => f.DefaultFormat = "application/xml");
        create.Should().Throw<InvalidOperationException>().WithMessage("*application/xml*");
    }

    [Fact]
    public void A_format_is_found_by_content_type_ignoring_parameters()
        => Formats().TryGet("application/cloudevents+json; charset=utf-8", out var format).Should().BeTrue();

    [Fact]
    public async Task Kafka_writes_the_format_with_a_content_type_header_and_reads_it_back()
    {
        var factory = new TarsKafkaSerializerFactory(Formats(f => f.DefaultFormat = IntegrationEventContentTypes.CloudEvents));
        var headers = new Headers { { "Content-Type", Encoding.UTF8.GetBytes("application/vnd.masstransit+json") } };
        var context = new SerializationContext(MessageComponentType.Value, "orders.order-placed", headers);

        var bytes = await factory.GetSerializer<FormatOrderPlaced>().SerializeAsync(Event(), context);

        headers.Should().ContainSingle(h => h.Key.Equals("content-type", StringComparison.OrdinalIgnoreCase));
        Encoding.UTF8.GetString(headers.GetLastBytes("content-type")).Should().Be(IntegrationEventContentTypes.CloudEvents);
        JsonDocument.Parse(bytes).RootElement.GetProperty("specversion").GetString().Should().Be("1.0");

        var read = factory.GetDeserializer<FormatOrderPlaced>().Deserialize(bytes, false, context);
        read.EventId.Should().Be(Id);
        read.Total.Should().Be(149.90m);
    }
}
