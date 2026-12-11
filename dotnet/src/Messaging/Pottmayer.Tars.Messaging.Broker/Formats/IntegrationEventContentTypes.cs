namespace Pottmayer.Tars.Messaging.Broker.Formats;

/// <summary>The <c>content-type</c> of each wire format the spec names.</summary>
public static class IntegrationEventContentTypes
{
    /// <summary>The Tars envelope, the default.</summary>
    public const string Tars = "application/vnd.tars.event+json";

    /// <summary>CloudEvents 1.0, structured mode.</summary>
    public const string CloudEvents = "application/cloudevents+json";

    /// <summary>MassTransit's own envelope, written by MassTransit's serializer.</summary>
    public const string MassTransit = "application/vnd.masstransit+json";
}
