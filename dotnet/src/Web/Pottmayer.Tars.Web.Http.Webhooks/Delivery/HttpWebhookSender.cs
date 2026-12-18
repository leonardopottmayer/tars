using System.Net.Http.Headers;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks.Delivery;

/// <summary>
/// Posts each attempt with the <see cref="HttpClient"/> named <see cref="ClientName"/> (no redirects, the
/// <see cref="WebhooksOptions.Timeout"/>), signed now with the endpoint's scheme and its secret, unprotected with the
/// context <c>tars.webhooks.{endpointId}</c>.
/// </summary>
public sealed class HttpWebhookSender(
    IHttpClientFactory clients,
    ISecretProtector secrets,
    TimeProvider time,
    IStandardWebhookSigner? standardSigner = null,
    IHttpSignatureWebhookSigner? httpSignatureSigner = null) : IWebhookSender
{
    /// <summary>The name of the <see cref="HttpClient"/> webhooks are sent with; configure it to add a proxy or a handler.</summary>
    public const string ClientName = "Pottmayer.Tars.Webhooks";

    public async Task<WebhookAttemptResult> SendAsync(WebhookDelivery delivery, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(delivery);
        var endpoint = delivery.Endpoint;
        var secret = secrets.Unprotect(endpoint.ProtectedSecret, WebhookSecrets.Context(endpoint.Id));
        var webhook = new OutgoingWebhook(delivery.WebhookId.ToString(), time.GetUtcNow(), endpoint.Url, delivery.Body);

        var headers = endpoint.Scheme switch
        {
            WebhookScheme.StandardWebhooks => Required(standardSigner, "AddTarsStandardWebhookSigner").Sign(
                webhook, new StandardWebhookKeys(secret.Split(' ', StringSplitOptions.RemoveEmptyEntries), endpoint.Id.ToString())),
            WebhookScheme.HttpSignatures => Required(httpSignatureSigner, "AddTarsHttpSignatureWebhookSigner").Sign(
                webhook, HttpSignatureKey(endpoint, secret)),
            _ => throw new NotSupportedException($"Unknown webhook scheme {endpoint.Scheme}."),
        };

        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint.Url) { Content = new ByteArrayContent(delivery.Body) };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue(webhook.ContentType);
        foreach (var (name, value) in headers)
            request.Headers.TryAddWithoutValidation(name, value);

        try
        {
            using var response = await clients.CreateClient(ClientName)
                .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
            var status = (int)response.StatusCode;
            var retryAfter = status is 429 or 503 && response.Headers.TryGetValues("Retry-After", out var values)
                ? values.FirstOrDefault()
                : null;
            return new WebhookAttemptResult(status, retryAfter, response.IsSuccessStatusCode ? null : $"The endpoint answered {status}.");
        }
        catch (HttpRequestException ex)
        {
            return new WebhookAttemptResult(null, Error: ex.Message);
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return new WebhookAttemptResult(null, Error: "The endpoint did not answer within the timeout.");
        }
    }

    private static SignatureKey HttpSignatureKey(WebhookDeliveryEndpoint endpoint, string secret)
    {
        var key = new SignatureKey(
            endpoint.KeyId ?? throw new InvalidOperationException($"Endpoint {endpoint.Id} signs with RFC 9421 but has no key id."),
            endpoint.Algorithm ?? throw new InvalidOperationException($"Endpoint {endpoint.Id} signs with RFC 9421 but has no algorithm."));
        return secret.StartsWith("-----BEGIN", StringComparison.Ordinal)
            ? key with { PrivateKeyPem = secret }
            : key with { Secret = Convert.FromBase64String(secret) };
    }

    private static T Required<T>(T? signer, string registration) where T : class
        => signer ?? throw new InvalidOperationException($"No {typeof(T).Name} is registered: call {registration}().");
}
