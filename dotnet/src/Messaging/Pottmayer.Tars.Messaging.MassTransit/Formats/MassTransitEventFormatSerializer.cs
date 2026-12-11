using System.Net.Mime;
using MassTransit;
using MassTransit.Serialization;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Formats;

namespace Pottmayer.Tars.Messaging.MassTransit.Formats;

/// <summary>
/// Puts an <see cref="IIntegrationEventFormat"/> (Tars envelope, CloudEvents, or one of the
/// application's) on MassTransit: as the serializer of a published message, and as the deserializer
/// MassTransit picks by <c>content-type</c> on the receiving side.
/// </summary>
/// <param name="format">The wire format.</param>
/// <param name="formats">The application's format service, for envelopes and payload JSON.</param>
public sealed class MassTransitEventFormatSerializer(IIntegrationEventFormat format, IntegrationEventFormats formats)
    : ISerializerFactory, IMessageSerializer, IMessageDeserializer
{
    // Only the message type the envelope names is supported, so on an endpoint with several
    // consumers each event reaches the consumer of its own type and no other.
    private const RawSerializerOptions ReadOptions = RawSerializerOptions.CopyHeaders;

    /// <inheritdoc cref="ISerializerFactory.ContentType" />
    public ContentType ContentType { get; } = new(format.ContentType);

    /// <inheritdoc />
    public IMessageSerializer CreateSerializer() => this;

    /// <inheritdoc />
    public IMessageDeserializer CreateDeserializer() => this;

    /// <inheritdoc />
    public MessageBody GetMessageBody<T>(SendContext<T> context)
        where T : class
        => context.Message is IIntegrationEvent @event
            ? new BytesMessageBody(formats.Write(@event, format))
            : throw new InvalidOperationException(
                $"{typeof(T).Name} is not an integration event, so it cannot be written as '{format.ContentType}'.");

    /// <inheritdoc />
    public ConsumeContext Deserialize(ReceiveContext receiveContext)
        => new BodyConsumeContext(receiveContext, Deserialize(receiveContext.Body, receiveContext.TransportHeaders, receiveContext.InputAddress));

    /// <inheritdoc />
    public SerializerContext Deserialize(MessageBody body, Headers headers, Uri? destinationAddress = null)
    {
        var envelope = format.Read(body.GetBytes());
        var eventType = formats.TypeOf(envelope);

        return new SystemTextJsonRawSerializerContext(
            SystemTextJsonMessageSerializer.Instance,
            formats.Json,
            ContentType,
            new RawMessageContext(headers, destinationAddress, ReadOptions),
            [MessageUrn.ForTypeString(eventType)],
            ReadOptions,
            formats.PayloadOf(envelope));
    }

    /// <inheritdoc />
    public MessageBody GetMessageBody(string text) => new StringMessageBody(text);

    /// <inheritdoc />
    public void Probe(ProbeContext context) => context.Add("contentType", format.ContentType);
}
