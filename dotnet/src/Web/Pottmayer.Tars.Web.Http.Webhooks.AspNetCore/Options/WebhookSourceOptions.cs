using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.Options;

/// <summary>
/// A system that sends webhooks to this application, and how they are checked. Named options: one per source,
/// bound from <c>Tars:Web:Http:Webhooks:Sources:{name}</c>.
/// </summary>
public sealed class WebhookSourceOptions
{
    /// <summary>The section the sources bind under: <c>Tars:Web:Http:Webhooks:Sources</c>, then the source's name.</summary>
    public const string SectionPrefix = "Tars:Web:Http:Webhooks:Sources";

    /// <summary>How its webhooks are signed.</summary>
    public WebhookScheme Scheme { get; set; } = WebhookScheme.StandardWebhooks;

    /// <summary>
    /// Standard Webhooks: the trusted <c>whsec_</c> secrets and <c>whpk_</c> public keys (several during a rotation).
    /// RFC 9421 leaves this empty: it trusts the source's keys (<c>AddTarsWebhookSourceKeys</c>, or an
    /// <c>ISignatureKeyResolver</c> keyed by the source's name), or else the registered <c>ISignatureKeyResolver</c>.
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
