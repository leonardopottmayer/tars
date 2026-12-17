using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>Where a <see cref="WebhookMessage"/> is.</summary>
public enum WebhookMessageStatus
{
    /// <summary>Waiting for its next attempt.</summary>
    Pending,

    /// <summary>Delivered.</summary>
    Delivered,

    /// <summary>Every attempt failed, or its endpoint was disabled. <see cref="WebhookMessage.Resend"/> tries again.</summary>
    Failed,
}

/// <summary>
/// One event to one endpoint, recorded in the transaction that caused it and sent by the dispatcher. The body is
/// stored as the bytes every attempt sends.
/// </summary>
public sealed class WebhookMessage
{
    /// <summary>The message id.</summary>
    public Guid Id { get; private set; }

    /// <summary>The endpoint it goes to.</summary>
    public Guid EndpointId { get; private set; }

    /// <summary>The <c>webhook-id</c>: the event id, the same on every attempt.</summary>
    public Guid WebhookId { get; private set; }

    /// <summary>The event type.</summary>
    public string EventType { get; private set; } = default!;

    /// <summary>The serialized body.</summary>
    public byte[] Body { get; private set; } = default!;

    /// <summary>Where it is.</summary>
    public WebhookMessageStatus Status { get; private set; }

    /// <summary>How many attempts failed.</summary>
    public int Attempts { get; private set; }

    /// <summary>When it was recorded.</summary>
    public DateTimeOffset CreatedAt { get; private set; }

    /// <summary>When the next attempt goes; null once delivered or failed.</summary>
    public DateTimeOffset? NextAttemptAt { get; private set; }

    /// <summary>When it was delivered.</summary>
    public DateTimeOffset? DeliveredAt { get; private set; }

    /// <summary>The status the endpoint last answered, if any.</summary>
    public int? LastStatusCode { get; private set; }

    /// <summary>Why the last attempt failed.</summary>
    public string? LastError { get; private set; }

    private WebhookMessage() { }

    /// <summary>A new message, due now. <see cref="IWebhookPublisher"/> creates them; create one by hand to send to a single endpoint.</summary>
    public static WebhookMessage Create(Guid endpointId, Guid webhookId, string eventType, byte[] body, DateTimeOffset now) => new()
    {
        Id = Guid.CreateVersion7(),
        EndpointId = endpointId,
        WebhookId = webhookId,
        EventType = eventType,
        Body = body,
        Status = WebhookMessageStatus.Pending,
        CreatedAt = now,
        NextAttemptAt = now,
    };

    /// <summary>Sends it again, from the first attempt, with the same <c>webhook-id</c>.</summary>
    public void Resend(TimeProvider clock)
    {
        Status = WebhookMessageStatus.Pending;
        Attempts = 0;
        NextAttemptAt = clock.GetUtcNow();
        LastError = null;
    }

    internal void Lease(DateTimeOffset until) => NextAttemptAt = until;

    internal void Record(WebhookDeliveryResult result)
    {
        Attempts++;
        LastStatusCode = result.StatusCode;
        LastError = result.Error;
        NextAttemptAt = result.NextAttemptAt;
        if (result.Delivered)
        {
            Status = WebhookMessageStatus.Delivered;
            DeliveredAt = result.At;
            NextAttemptAt = null;
        }
        else if (result.NextAttemptAt is null)
        {
            Status = WebhookMessageStatus.Failed;
        }
    }
}
