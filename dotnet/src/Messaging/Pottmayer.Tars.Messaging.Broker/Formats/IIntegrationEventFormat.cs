namespace Pottmayer.Tars.Messaging.Broker.Formats;

/// <summary>
/// A wire format for integration events, identified by its <c>content-type</c>. Tars ships the Tars
/// envelope and CloudEvents; an application can add its own.
/// </summary>
public interface IIntegrationEventFormat
{
    /// <summary>The <c>content-type</c> this format is written with and recognized by.</summary>
    string ContentType { get; }

    /// <summary>Writes an envelope as this format's bytes.</summary>
    byte[] Write(IntegrationEventEnvelope envelope);

    /// <summary>Reads this format's bytes back into an envelope.</summary>
    /// <exception cref="System.Text.Json.JsonException">The body is not valid for this format.</exception>
    IntegrationEventEnvelope Read(ReadOnlySpan<byte> body);
}
