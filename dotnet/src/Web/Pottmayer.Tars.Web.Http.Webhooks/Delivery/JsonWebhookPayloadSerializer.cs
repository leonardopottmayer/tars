using System.Text.Json;
using Pottmayer.Tars.Core.Primitives.Json;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.Delivery;

/// <summary>
/// The payload of spec/webhooks.md: <c>{ "type", "version", "timestamp", "data" }</c>, written with the JSON contract
/// (<see cref="TarsJson"/>) unless other options are given.
/// </summary>
public sealed class JsonWebhookPayloadSerializer(JsonSerializerOptions? options = null) : IWebhookPayloadSerializer
{
    private readonly JsonSerializerOptions _options = options ?? TarsJson.CreateOptions();

    public byte[] Serialize(WebhookEvent webhookEvent)
    {
        ArgumentNullException.ThrowIfNull(webhookEvent);
        return JsonSerializer.SerializeToUtf8Bytes(
            new Payload(webhookEvent.Type, webhookEvent.Version, webhookEvent.OccurredAt.ToUniversalTime(), webhookEvent.Data),
            _options);
    }

    private sealed record Payload(string Type, int Version, DateTimeOffset Timestamp, object? Data);
}
