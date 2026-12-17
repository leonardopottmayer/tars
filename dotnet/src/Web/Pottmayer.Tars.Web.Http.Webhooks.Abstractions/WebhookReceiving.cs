namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>
/// A system that sends webhooks to this application, and how they are checked. Named options: one per source,
/// bound from <c>Tars:Web:Http:Webhooks:Sources:{name}</c>.
/// </summary>
public sealed class WebhookSourceOptions
{
    /// <summary>The section a source binds from, under the webhook section: <c>Sources:{name}</c>.</summary>
    public const string SourcesSection = "Sources";

    /// <summary>How its webhooks are signed.</summary>
    public WebhookScheme Scheme { get; set; } = WebhookScheme.StandardWebhooks;

    /// <summary>
    /// Standard Webhooks: the trusted <c>whsec_</c> secrets and <c>whpk_</c> public keys (several during a rotation).
    /// RFC 9421 checks against the registered <c>ISignatureKeyResolver</c> and leaves this empty.
    /// </summary>
    public string[] Keys { get; set; } = [];

    /// <summary>The endpoint id the sender signs with <c>v2a</c>; required with <c>whpk_</c> keys.</summary>
    public string? EndpointId { get; set; }

    /// <summary>Whether the settings are usable.</summary>
    public bool IsValid() => Scheme switch
    {
        WebhookScheme.StandardWebhooks => Keys.Length > 0 && (EndpointId is not null || !Keys.Any(k => k.StartsWith("whpk_", StringComparison.Ordinal))),
        _ => true,
    };
}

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
