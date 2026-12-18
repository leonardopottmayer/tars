namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>The header names of spec/webhooks.md.</summary>
public static class WebhookHeaders
{
    public const string Id = "webhook-id";
    public const string Timestamp = "webhook-timestamp";
    public const string Signature = "webhook-signature";
    public const string ContentDigest = "content-digest";
    public const string SignatureInput = "signature-input";
    public const string HttpSignature = "signature";
}

/// <summary>One attempt to send a webhook: the bytes of the body are signed and sent as they are.</summary>
/// <param name="Id">The message id (<c>webhook-id</c>): the event id, the same on every attempt.</param>
/// <param name="Timestamp">When this attempt is signed (<c>webhook-timestamp</c>).</param>
/// <param name="Url">The endpoint's URL.</param>
/// <param name="Body">The serialized body.</param>
public sealed record OutgoingWebhook(string Id, DateTimeOffset Timestamp, string Url, ReadOnlyMemory<byte> Body)
{
    /// <summary>The <c>content-type</c> sent with the body.</summary>
    public string ContentType { get; init; } = "application/json";
}

/// <summary>A webhook as it arrived: the method, the full URL, the header fields in order and the raw body.</summary>
public sealed record IncomingWebhook(
    string Method,
    string Url,
    IReadOnlyList<KeyValuePair<string, string>> Headers,
    ReadOnlyMemory<byte> Body)
{
    /// <summary>The value of a header field (several instances joined with <c>, </c>), or <c>null</c>.</summary>
    public string? Header(string name)
    {
        var values = Headers.Where(h => string.Equals(h.Key, name, StringComparison.OrdinalIgnoreCase)).Select(h => h.Value).ToList();
        return values.Count == 0 ? null : string.Join(", ", values);
    }
}

/// <summary>
/// Standard Webhooks keys. To sign: <c>whsec_</c> secrets (<c>v1</c>) and <c>whsk_</c> private keys (<c>v2a</c>); to
/// verify: <c>whsec_</c> secrets and <c>whpk_</c> public keys. Several keys sign or are trusted at once, for rotation.
/// </summary>
/// <param name="Keys">The keys, each with its prefix.</param>
/// <param name="EndpointId">The endpoint's id, which <c>v2a</c> signs; never sent. Required with <c>whsk_</c> and <c>whpk_</c> keys.</param>
public sealed record StandardWebhookKeys(IReadOnlyList<string> Keys, string? EndpointId = null);

/// <summary>
/// The RFC 9421 webhook profile: the label, the covered components in order, the <c>tag</c> parameter and the
/// content digest algorithm. <see cref="Default"/> is spec/webhooks.md's; an application registers its own to
/// change it.
/// </summary>
public sealed record HttpSignatureWebhookProfile(string Label, IReadOnlyList<string> Components, string Tag, string DigestAlgorithm)
{
    /// <summary>The profile of spec/webhooks.md.</summary>
    public static HttpSignatureWebhookProfile Default { get; } = new(
        "webhook",
        ["\"@method\"", "\"@authority\"", "\"@path\"", "\"@query\"", "\"content-type\"", "\"content-digest\"", "\"webhook-id\""],
        "tars-webhook",
        "sha-256");
}
