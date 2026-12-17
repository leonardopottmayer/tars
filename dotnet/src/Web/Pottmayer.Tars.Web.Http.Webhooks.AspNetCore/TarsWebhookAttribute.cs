namespace Pottmayer.Tars.Web.Http.Webhooks.AspNetCore;

/// <summary>
/// Makes an endpoint receive webhooks from <see cref="Source"/>: the signature is checked before the endpoint runs
/// (<c>401</c> when it fails), and a repeated <c>webhook-id</c> is answered <c>204</c> without running it again. On a
/// controller or action, or through <c>RequireTarsWebhook()</c> on a minimal API endpoint. Needs
/// <c>UseTarsWebhooks()</c> in the pipeline.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class TarsWebhookAttribute(string source) : Attribute
{
    /// <summary>The source, as registered with <c>AddTarsWebhookSource</c>.</summary>
    public string Source { get; } = string.IsNullOrWhiteSpace(source) ? throw new ArgumentException("A webhook source has a name.", nameof(source)) : source;
}
