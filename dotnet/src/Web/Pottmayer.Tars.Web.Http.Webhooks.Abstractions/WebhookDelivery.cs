namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>How an endpoint's webhooks are signed.</summary>
public enum WebhookScheme
{
    /// <summary>Standard Webhooks: <c>webhook-signature</c> with <c>v1</c> (HMAC) or <c>v2a</c> (ed25519) signatures.</summary>
    StandardWebhooks,

    /// <summary>The RFC 9421 webhook profile.</summary>
    HttpSignatures,
}

/// <summary>A fact to send as a webhook to every endpoint that subscribes to its <see cref="Type"/>.</summary>
/// <param name="Id">The event id: the <c>webhook-id</c> of every message it becomes.</param>
/// <param name="Type">The event name, as spec/events.md names it (<c>orders.order-paid</c>).</param>
/// <param name="Version">The event version.</param>
/// <param name="OccurredAt">When the fact happened: the payload's <c>timestamp</c>.</param>
/// <param name="Data">The payload's <c>data</c>.</param>
public sealed record WebhookEvent(Guid Id, string Type, int Version, DateTimeOffset OccurredAt, object? Data);

/// <summary>Turns an event into the bytes of the request body. The default writes spec/webhooks.md's payload.</summary>
public interface IWebhookPayloadSerializer
{
    /// <summary>The body, serialized once: every attempt to every endpoint sends these bytes.</summary>
    byte[] Serialize(WebhookEvent webhookEvent);
}

/// <summary>
/// Records a webhook to every enabled endpoint that subscribes to the event, in the caller's transaction: nothing
/// is sent if the transaction rolls back. Sending happens later, in the dispatcher.
/// </summary>
public interface IWebhookPublisher
{
    /// <summary>Records one message per subscribed endpoint of <paramref name="owner"/> (endpoints without an owner when null).</summary>
    Task PublishAsync(WebhookEvent webhookEvent, string? owner = null, CancellationToken cancellationToken = default);
}

/// <summary>A message the dispatcher has claimed and will try to send now, with what it needs to sign it.</summary>
/// <param name="MessageId">The stored message.</param>
/// <param name="WebhookId">The <c>webhook-id</c>.</param>
/// <param name="Body">The serialized body.</param>
/// <param name="Attempts">How many attempts already failed.</param>
/// <param name="Endpoint">The endpoint it goes to.</param>
public sealed record WebhookDelivery(Guid MessageId, Guid WebhookId, byte[] Body, int Attempts, WebhookDeliveryEndpoint Endpoint);

/// <summary>The endpoint of a <see cref="WebhookDelivery"/>.</summary>
/// <param name="Id">The endpoint id; <c>v2a</c> signs it, and the secret is protected with <c>tars.webhooks.{Id}</c>.</param>
/// <param name="Url">Where the webhook is posted.</param>
/// <param name="Scheme">How it is signed.</param>
/// <param name="ProtectedSecret">
/// The signing secret, protected (<c>ISecretProtector</c>). Standard Webhooks: the <c>whsec_</c>/<c>whsk_</c> keys,
/// separated by spaces. RFC 9421: a PEM private key, or the base64 of an HMAC secret.
/// </param>
/// <param name="KeyId">The RFC 9421 <c>keyid</c>.</param>
/// <param name="Algorithm">The RFC 9421 algorithm.</param>
/// <param name="Disabled">Whether the endpoint was disabled after the message was recorded: the message then fails unsent.</param>
/// <param name="FailingSince">When the endpoint's current run of failures began, or null while it delivers.</param>
public sealed record WebhookDeliveryEndpoint(
    Guid Id,
    string Url,
    WebhookScheme Scheme,
    string ProtectedSecret,
    string? KeyId,
    string? Algorithm,
    bool Disabled,
    DateTimeOffset? FailingSince);

/// <summary>What the receiver did with one attempt.</summary>
/// <param name="StatusCode">The response status, or null when no answer came (timeout, connection error).</param>
/// <param name="RetryAfter">The <c>Retry-After</c> header, as sent.</param>
/// <param name="Error">Why the attempt failed, for diagnosis.</param>
public sealed record WebhookAttemptResult(int? StatusCode, string? RetryAfter = null, string? Error = null);

/// <summary>Signs and posts one attempt.</summary>
public interface IWebhookSender
{
    /// <summary>Sends <paramref name="delivery"/>, signed now. Never throws for the receiver's failures: they come back in the result.</summary>
    Task<WebhookAttemptResult> SendAsync(WebhookDelivery delivery, CancellationToken cancellationToken = default);
}

/// <summary>What an answer means for the message.</summary>
public enum WebhookOutcome
{
    /// <summary>Delivered.</summary>
    Delivered,

    /// <summary>Failed; tried again on the schedule.</summary>
    Retry,

    /// <summary>Failed, and the endpoint is disabled (<c>410 Gone</c>).</summary>
    Disable,
}

/// <summary>Decides what an answer means and when the next attempt goes. The default is spec/webhooks.md's.</summary>
public interface IWebhookRetryPolicy
{
    /// <summary>The outcome of an answer with <paramref name="statusCode"/> (null: no answer).</summary>
    WebhookOutcome Classify(int? statusCode);

    /// <summary>
    /// How long after the failure at <paramref name="failedAt"/> the next attempt goes, before jitter, honoring
    /// <paramref name="retryAfter"/>; null when <paramref name="failedAttempt"/> was the last.
    /// </summary>
    TimeSpan? NextDelay(int failedAttempt, string? retryAfter, DateTimeOffset failedAt);
}

/// <summary>The result of one attempt, to record.</summary>
/// <param name="MessageId">The message.</param>
/// <param name="EndpointId">Its endpoint.</param>
/// <param name="At">When the attempt ended.</param>
/// <param name="Delivered">Whether it was delivered.</param>
/// <param name="NextAttemptAt">When to try again; null when delivered or failed for good.</param>
/// <param name="DisableEndpoint">Whether to disable the endpoint.</param>
/// <param name="StatusCode">The answer's status, if any.</param>
/// <param name="Error">Why it failed.</param>
public sealed record WebhookDeliveryResult(
    Guid MessageId,
    Guid EndpointId,
    DateTimeOffset At,
    bool Delivered,
    DateTimeOffset? NextAttemptAt,
    bool DisableEndpoint,
    int? StatusCode,
    string? Error);

/// <summary>Where the dispatcher claims due messages and records what happened to them.</summary>
public interface IWebhookDeliveryStore
{
    /// <summary>
    /// Claims up to <paramref name="batchSize"/> messages due at <paramref name="now"/> and hides them from other
    /// dispatchers until <paramref name="leaseUntil"/>.
    /// </summary>
    Task<IReadOnlyList<WebhookDelivery>> LeaseDueAsync(
        DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize, CancellationToken cancellationToken = default);

    /// <summary>Records the results of a batch.</summary>
    Task RecordAsync(IReadOnlyList<WebhookDeliveryResult> results, CancellationToken cancellationToken = default);

    /// <summary>
    /// Deletes up to <paramref name="batchSize"/> messages delivered before <paramref name="deliveredBefore"/>, oldest
    /// recorded first. Failed messages stay, to be resent or inspected. Returns how many were deleted.
    /// </summary>
    Task<int> PurgeAsync(DateTimeOffset deliveredBefore, int batchSize, CancellationToken cancellationToken = default);
}
