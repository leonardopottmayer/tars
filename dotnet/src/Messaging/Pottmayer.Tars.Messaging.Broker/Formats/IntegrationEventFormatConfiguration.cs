using System.Text.Json;
using Pottmayer.Tars.Core.Primitives.Json;
using Pottmayer.Tars.Messaging.Abstractions;

namespace Pottmayer.Tars.Messaging.Broker.Formats;

/// <summary>
/// Which wire format each event is published in, which formats are read, and how payloads are
/// serialized. Configure it with <c>AddTarsIntegrationEventFormats(...)</c>; the broker providers use
/// the defaults when the application configures nothing.
/// </summary>
public sealed class IntegrationEventFormatConfiguration
{
    private readonly Dictionary<Type, string> _eventFormats = [];

    /// <summary>
    /// The format every event is published in unless <see cref="Use{TIntegrationEvent}"/> says
    /// otherwise. A <c>content-type</c> from <see cref="IntegrationEventContentTypes"/> or from a format
    /// added to <see cref="Formats"/>. Defaults to the Tars envelope.
    /// </summary>
    public string DefaultFormat { get; set; } = IntegrationEventContentTypes.Tars;

    /// <summary>
    /// The application part of the publisher (<c>source</c> = <c>{application}/{area}</c>). Defaults
    /// to the entry assembly name, lowercased.
    /// </summary>
    public string? Application { get; set; }

    /// <summary>How payloads are serialized. Defaults to the spec's JSON conventions.</summary>
    public JsonSerializerOptions Json { get; set; } = TarsJson.CreateOptions();

    /// <summary>
    /// The formats this application writes and reads, besides MassTransit's own. A consumer accepts
    /// every one of them, picked by <c>content-type</c>. Add a format of your own here.
    /// </summary>
    public IList<IIntegrationEventFormat> Formats { get; } = [new TarsEnvelopeFormat(), new CloudEventsFormat()];

    /// <summary>The per-event overrides declared so far.</summary>
    public IReadOnlyDictionary<Type, string> EventFormats => _eventFormats;

    /// <summary>Publishes <typeparamref name="TIntegrationEvent"/> in another format.</summary>
    /// <param name="contentType">The format's <c>content-type</c>.</param>
    /// <returns>The same configuration, for chaining.</returns>
    public IntegrationEventFormatConfiguration Use<TIntegrationEvent>(string contentType)
        where TIntegrationEvent : IIntegrationEvent
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(contentType);
        _eventFormats[typeof(TIntegrationEvent)] = contentType;
        return this;
    }
}
