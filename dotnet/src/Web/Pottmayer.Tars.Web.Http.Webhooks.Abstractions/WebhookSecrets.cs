using System.Security.Cryptography;

namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>Endpoint secrets: new ones, and the context they are protected with at rest.</summary>
public static class WebhookSecrets
{
    /// <summary>The <c>ISecretProtector</c> context of an endpoint's secret: <c>tars.webhooks.{endpointId}</c>.</summary>
    public static string Context(Guid endpointId) => $"tars.webhooks.{endpointId}";

    /// <summary>A new Standard Webhooks <c>v1</c> secret: <c>whsec_</c> and 32 random bytes in base64.</summary>
    public static string NewStandardSecret() => "whsec_" + Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
}
