using System.Text;
using Confluent.Kafka;
using MassTransit.KafkaIntegration.Serializers;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.Broker.Formats;

namespace Pottmayer.Tars.Messaging.MassTransit.Kafka.Formats;

/// <summary>
/// Kafka's value serializers for the Tars wire formats. An event is written in its configured format
/// with a <c>content-type</c> header; a consumer reads by that header. MassTransit's own format, and
/// anything without a known <c>content-type</c>, goes to MassTransit's serializer.
/// </summary>
/// <param name="formats">The application's format service.</param>
/// <param name="fallback">MassTransit's serializer factory, for its own format.</param>
public sealed class TarsKafkaSerializerFactory(IntegrationEventFormats formats, IKafkaSerializerFactory? fallback = null)
    : IKafkaSerializerFactory
{
    /// <summary>The Kafka header the format's content type travels in.</summary>
    public const string ContentTypeHeader = "content-type";

    private readonly IKafkaSerializerFactory _fallback = fallback ?? new DefaultKafkaSerializerFactory();

    /// <inheritdoc />
    public System.Net.Mime.ContentType ContentType => _fallback.ContentType;

    /// <inheritdoc />
    public IAsyncSerializer<T> GetSerializer<T>()
        => typeof(IIntegrationEvent).IsAssignableFrom(typeof(T)) && formats.FormatFor(typeof(T)) is { } format
            ? new Serializer<T>(formats, format)
            : _fallback.GetSerializer<T>();

    /// <inheritdoc />
    public IDeserializer<T> GetDeserializer<T>()
        => typeof(IIntegrationEvent).IsAssignableFrom(typeof(T))
            ? new Deserializer<T>(formats, _fallback.GetDeserializer<T>())
            : _fallback.GetDeserializer<T>();

    private sealed class Serializer<T>(IntegrationEventFormats formats, IIntegrationEventFormat format) : IAsyncSerializer<T>
    {
        public Task<byte[]> SerializeAsync(T data, SerializationContext context)
        {
            if (context.Headers is { } headers)
            {
                foreach (var name in headers.Select(h => h.Key).Where(IsContentType).Distinct().ToList())
                    headers.Remove(name);
                headers.Add(ContentTypeHeader, Encoding.UTF8.GetBytes(format.ContentType));
            }

            return Task.FromResult(formats.Write((IIntegrationEvent)data!, format));
        }
    }

    private sealed class Deserializer<T>(IntegrationEventFormats formats, IDeserializer<T> fallback) : IDeserializer<T>
    {
        public T Deserialize(ReadOnlySpan<byte> data, bool isNull, SerializationContext context)
        {
            var contentType = context.Headers?.LastOrDefault(h => IsContentType(h.Key))?.GetValueBytes() is { } bytes
                ? Encoding.UTF8.GetString(bytes)
                : null;

            if (isNull || !formats.TryGet(contentType, out var format))
                return fallback.Deserialize(data, isNull, context);

            return (T)formats.ToEvent(format.Read(data), typeof(T));
        }
    }

    private static bool IsContentType(string name) => string.Equals(name, ContentTypeHeader, StringComparison.OrdinalIgnoreCase);
}
