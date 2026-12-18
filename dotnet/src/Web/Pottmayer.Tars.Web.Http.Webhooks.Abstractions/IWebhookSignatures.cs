using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>Signs a webhook as Standard Webhooks says (the default scheme of spec/webhooks.md).</summary>
public interface IStandardWebhookSigner
{
    /// <summary>The headers to send: <c>webhook-id</c>, <c>webhook-timestamp</c> and <c>webhook-signature</c> with one signature per key.</summary>
    IReadOnlyList<KeyValuePair<string, string>> Sign(OutgoingWebhook webhook, StandardWebhookKeys keys);
}

/// <summary>Verifies a Standard Webhooks signature, the timestamp tolerance included.</summary>
public interface IStandardWebhookVerifier
{
    /// <summary>Success when one signature verifies with a trusted key; otherwise a <see cref="WebhookErrors"/> error.</summary>
    Result Verify(IncomingWebhook webhook, StandardWebhookKeys trusted);
}

/// <summary>Signs a webhook with the RFC 9421 webhook profile.</summary>
public interface IHttpSignatureWebhookSigner
{
    /// <summary>
    /// The headers to send besides <c>content-type</c>: <c>content-digest</c>, <c>webhook-id</c>,
    /// <c>webhook-timestamp</c>, <c>signature-input</c> and <c>signature</c>.
    /// </summary>
    IReadOnlyList<KeyValuePair<string, string>> Sign(OutgoingWebhook webhook, SignatureKey key);
}

/// <summary>Verifies a webhook signed with the RFC 9421 webhook profile, against the trusted keys.</summary>
public interface IHttpSignatureWebhookVerifier
{
    /// <summary>
    /// Success when the signature verifies and meets the profile; otherwise a <see cref="WebhookErrors"/> error.
    /// <paramref name="trusted"/> are the sender's keys; <c>null</c> trusts the registered <see cref="ISignatureKeyResolver"/>.
    /// </summary>
    ValueTask<Result> VerifyAsync(IncomingWebhook webhook, ISignatureKeyResolver? trusted = null, CancellationToken cancellationToken = default);
}
