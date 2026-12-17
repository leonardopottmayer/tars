namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>
/// The <c>webhook-id</c>s already processed, per source: a sender retries at-least-once, and a repeated id is answered
/// without being processed again. The default keeps them in the Tars cache.
/// </summary>
public interface IWebhookDuplicateStore
{
    /// <summary>Claims <paramref name="webhookId"/>; false when it was already claimed, so the webhook is a duplicate.</summary>
    ValueTask<bool> TryClaimAsync(string source, string webhookId, CancellationToken cancellationToken = default);

    /// <summary>Gives the claim up after processing failed, so the sender's retry is processed.</summary>
    ValueTask ReleaseAsync(string source, string webhookId, CancellationToken cancellationToken = default);
}
