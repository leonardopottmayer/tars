using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>
/// A URL that receives webhooks: the event types it subscribes to, how its webhooks are signed, and its secret,
/// stored protected with the context <c>tars.webhooks.{Id}</c>.
/// </summary>
public sealed class WebhookEndpoint
{
    /// <summary>The endpoint id. Standard Webhooks <c>v2a</c> signs it.</summary>
    public Guid Id { get; private set; }

    /// <summary>Whose endpoint this is (a customer, an account...), or null. A publish reaches only its owner's endpoints.</summary>
    public string? Owner { get; private set; }

    /// <summary>Where webhooks are posted.</summary>
    public string Url { get; private set; } = default!;

    /// <summary>How its webhooks are signed.</summary>
    public WebhookScheme Scheme { get; private set; }

    // Space-separated event types; empty subscribes to every type.
    private string EventTypeList { get; set; } = "";

    /// <summary>The event types it receives; empty receives every type.</summary>
    public IReadOnlyList<string> EventTypes => EventTypeList.Split(' ', StringSplitOptions.RemoveEmptyEntries);

    /// <summary>The signing secret, protected. See <see cref="WebhookDeliveryEndpoint.ProtectedSecret"/> for what it holds.</summary>
    public string ProtectedSecret { get; private set; } = default!;

    /// <summary>The RFC 9421 <c>keyid</c>.</summary>
    public string? KeyId { get; private set; }

    /// <summary>The RFC 9421 algorithm.</summary>
    public string? Algorithm { get; private set; }

    /// <summary>When it was created.</summary>
    public DateTimeOffset CreatedAt { get; private set; }

    /// <summary>When it was disabled; null while it receives webhooks.</summary>
    public DateTimeOffset? DisabledAt { get; private set; }

    /// <summary>When its current run of failures began; null while it delivers.</summary>
    public DateTimeOffset? FailingSince { get; private set; }

    /// <summary>Whether it receives webhooks.</summary>
    public bool IsEnabled => DisabledAt is null;

    private WebhookEndpoint() { }

    /// <summary>A new enabled endpoint.</summary>
    /// <param name="url">An absolute <c>https</c> (or <c>http</c>) URL.</param>
    /// <param name="scheme">How its webhooks are signed.</param>
    /// <param name="secret">
    /// Standard Webhooks: <c>whsec_</c>/<c>whsk_</c> keys separated by spaces (<c>WebhookSecrets.NewStandardSecret()</c>).
    /// RFC 9421: a PEM private key, or the base64 of an HMAC secret.
    /// </param>
    /// <param name="protector">Protects the secret at rest.</param>
    /// <param name="clock">The clock.</param>
    /// <param name="eventTypes">The event types it receives; none receives every type.</param>
    /// <param name="owner">Whose endpoint this is.</param>
    /// <param name="keyId">The RFC 9421 <c>keyid</c> (that scheme only).</param>
    /// <param name="algorithm">The RFC 9421 algorithm (that scheme only).</param>
    public static WebhookEndpoint Create(
        string url,
        WebhookScheme scheme,
        string secret,
        ISecretProtector protector,
        TimeProvider clock,
        IEnumerable<string>? eventTypes = null,
        string? owner = null,
        string? keyId = null,
        string? algorithm = null)
    {
        ArgumentNullException.ThrowIfNull(clock);
        var endpoint = new WebhookEndpoint { Id = Guid.CreateVersion7(), Owner = owner, Scheme = scheme, CreatedAt = clock.GetUtcNow() };
        endpoint.ChangeUrl(url);
        endpoint.Subscribe(eventTypes);
        endpoint.SetSecret(secret, protector, keyId, algorithm);
        return endpoint;
    }

    /// <summary>Points the endpoint at another URL.</summary>
    public void ChangeUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("https" or "http"))
            throw new ArgumentException("A webhook endpoint's URL is an absolute http or https URL.", nameof(url));
        Url = url;
    }

    /// <summary>Replaces the event types it receives; none receives every type.</summary>
    public void Subscribe(IEnumerable<string>? eventTypes)
    {
        var types = (eventTypes ?? []).ToList();
        if (types.Any(t => string.IsNullOrWhiteSpace(t) || t.Contains(' ')))
            throw new ArgumentException("An event type is a name without spaces.", nameof(eventTypes));
        EventTypeList = string.Join(' ', types.Distinct());
    }

    /// <summary>
    /// Replaces the signing secret (and, for RFC 9421, the key id and algorithm). To rotate a Standard Webhooks
    /// secret, set the new and the old key separated by a space for a while: both sign.
    /// </summary>
    public void SetSecret(string secret, ISecretProtector protector, string? keyId = null, string? algorithm = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(secret);
        ArgumentNullException.ThrowIfNull(protector);
        if (Scheme == WebhookScheme.HttpSignatures && (string.IsNullOrWhiteSpace(keyId) || string.IsNullOrWhiteSpace(algorithm)))
            throw new ArgumentException("An RFC 9421 endpoint needs a key id and an algorithm.");
        ProtectedSecret = protector.Protect(secret, WebhookSecrets.Context(Id));
        KeyId = Scheme == WebhookScheme.HttpSignatures ? keyId : null;
        Algorithm = Scheme == WebhookScheme.HttpSignatures ? algorithm : null;
    }

    /// <summary>Whether it receives events of <paramref name="eventType"/>.</summary>
    public bool Subscribes(string eventType) => EventTypeList.Length == 0 || EventTypes.Contains(eventType);

    /// <summary>Stops sending to it; its pending messages fail unsent.</summary>
    public void Disable(TimeProvider clock) => DisabledAt ??= clock.GetUtcNow();

    /// <summary>Sends to it again. Messages that failed while it was disabled are not resent; resend them by hand.</summary>
    public void Enable()
    {
        DisabledAt = null;
        FailingSince = null;
    }

    internal void Record(WebhookDeliveryResult result)
    {
        if (result.Delivered)
            FailingSince = null;
        else
            FailingSince ??= result.At;
        if (result.DisableEndpoint)
            DisabledAt ??= result.At;
    }
}
