using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks.Delivery;

/// <summary>
/// One dispatch pass: claim the due messages, send them at once, and record each outcome. Sending happens outside
/// any transaction, so delivery is at-least-once: a crash after the receiver answered sends the message again,
/// with the same <c>webhook-id</c>.
/// </summary>
public sealed class WebhookDispatcher(
    IWebhookDeliveryStore store,
    IWebhookSender sender,
    IWebhookRetryPolicy policy,
    IOptions<WebhooksOptions> options,
    TimeProvider time,
    ILogger<WebhookDispatcher> logger)
{
    /// <summary>Sends the messages due now. Returns how many were claimed.</summary>
    public async Task<int> DispatchOnceAsync(CancellationToken cancellationToken = default)
    {
        var o = options.Value;
        var now = time.GetUtcNow();
        var leased = await store.LeaseDueAsync(now, now + o.LeaseDuration, o.BatchSize, cancellationToken).ConfigureAwait(false);
        if (leased.Count == 0)
            return 0;

        // ponytail: the whole batch at once, bounded by BatchSize; a per-endpoint limit when one receiver can't take it.
        var results = await Task.WhenAll(leased.Select(d => AttemptAsync(d, o, cancellationToken))).ConfigureAwait(false);
        await store.RecordAsync(results, cancellationToken).ConfigureAwait(false);
        return leased.Count;
    }

    /// <summary>
    /// Deletes one batch of messages delivered more than <see cref="WebhooksOptions.RetentionPeriod"/> ago. Returns how
    /// many; 0 when <see cref="WebhooksOptions.PurgeEnabled"/> is off.
    /// </summary>
    public Task<int> PurgeOnceAsync(CancellationToken cancellationToken = default)
    {
        var o = options.Value;
        return o.PurgeEnabled
            ? store.PurgeAsync(time.GetUtcNow() - o.RetentionPeriod, o.PurgeBatchSize, cancellationToken)
            : Task.FromResult(0);
    }

    private async Task<WebhookDeliveryResult> AttemptAsync(WebhookDelivery delivery, WebhooksOptions o, CancellationToken cancellationToken)
    {
        var endpoint = delivery.Endpoint;
        if (endpoint.Disabled)
            return new(delivery.MessageId, endpoint.Id, time.GetUtcNow(), false, null, false, null, "The endpoint is disabled.");

        WebhookAttemptResult attempt;
        try
        {
            attempt = await sender.SendAsync(delivery, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
        {
            logger.LogError(ex, "Webhook {MessageId} to endpoint {EndpointId} could not be sent.", delivery.MessageId, endpoint.Id);
            attempt = new WebhookAttemptResult(null, Error: ex.Message);
        }

        var at = time.GetUtcNow();
        var outcome = policy.Classify(attempt.StatusCode);
        if (outcome == WebhookOutcome.Delivered)
            return new(delivery.MessageId, endpoint.Id, at, true, null, false, attempt.StatusCode, null);

        var disable = outcome == WebhookOutcome.Disable || at - (endpoint.FailingSince ?? at) >= o.DisableEndpointAfter;
        var delay = disable ? null : policy.NextDelay(delivery.Attempts + 1, attempt.RetryAfter, at);
        var next = delay is { } d ? at + d + d * (Random.Shared.NextDouble() * o.MaxJitter) : (DateTimeOffset?)null;
        if (disable)
            logger.LogWarning("Webhook endpoint {EndpointId} is disabled: {Reason}.", endpoint.Id,
                outcome == WebhookOutcome.Disable ? "it answered 410 Gone" : "nothing was delivered to it for too long");
        return new(delivery.MessageId, endpoint.Id, at, false, next, disable, attempt.StatusCode, attempt.Error);
    }
}
