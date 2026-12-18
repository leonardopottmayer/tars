using System.Globalization;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Signatures;
using Pottmayer.Tars.Web.Http.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks;

/// <inheritdoc cref="IHttpSignatureWebhookSigner"/>
public sealed class HttpSignatureWebhookSigner(IHttpMessageSigner signer, HttpSignatureWebhookProfile profile) : IHttpSignatureWebhookSigner
{
    public IReadOnlyList<KeyValuePair<string, string>> Sign(OutgoingWebhook webhook, SignatureKey key)
    {
        var created = webhook.Timestamp.ToUnixTimeSeconds();
        List<KeyValuePair<string, string>> headers =
        [
            new(WebhookHeaders.ContentDigest, ContentDigest.Compute(profile.DigestAlgorithm, webhook.Body.Span)),
            new(WebhookHeaders.Id, webhook.Id),
            new(WebhookHeaders.Timestamp, created.ToString(CultureInfo.InvariantCulture)),
        ];
        var message = HttpSignatureMessage.Request("POST", webhook.Url, [new("content-type", webhook.ContentType), .. headers]);
        var input = new HttpSignatureInput(profile.Label, profile.Components,
            [new("created", created), new("keyid", key.Id), new("alg", key.Algorithm), new("tag", profile.Tag)]);
        var signature = signer.Sign(message, input, key);
        headers.Add(new(WebhookHeaders.SignatureInput, signature.SignatureInput));
        headers.Add(new(WebhookHeaders.HttpSignature, signature.Signature));
        return headers;
    }
}

/// <inheritdoc cref="IHttpSignatureWebhookVerifier"/>
public sealed class HttpSignatureWebhookVerifier(
    IHttpMessageVerifier verifier,
    HttpSignatureWebhookProfile profile,
    IOptions<WebhooksOptions> options) : IHttpSignatureWebhookVerifier
{
    public async ValueTask<Result> VerifyAsync(IncomingWebhook webhook, ISignatureKeyResolver? trusted = null, CancellationToken cancellationToken = default)
    {
        var policy = new HttpSignatureVerificationPolicy
        {
            Label = profile.Label,
            RequiredComponents = profile.Components,
            Tolerance = options.Value.Tolerance,
            Keys = trusted,
        };
        var verification = await verifier.VerifyAsync(
            HttpSignatureMessage.Request(webhook.Method, webhook.Url, webhook.Headers), webhook.Body, policy, cancellationToken);
        return verification.Outcome switch
        {
            HttpSignatureOutcome.Valid => Result.Success(),
            HttpSignatureOutcome.OutOfTime => Result.Failure(WebhookErrors.TimestampOutOfRange),
            _ => Result.Failure(WebhookErrors.InvalidSignature),
        };
    }
}
