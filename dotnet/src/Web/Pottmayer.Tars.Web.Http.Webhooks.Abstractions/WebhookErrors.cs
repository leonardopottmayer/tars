using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>The errors of spec/webhooks.md.</summary>
public static class WebhookErrors
{
    public static readonly Error InvalidSignature =
        Error.Unauthorized("Tars.Webhooks.InvalidSignature", "The webhook signature is missing or not valid.");

    public static readonly Error TimestampOutOfRange =
        Error.Unauthorized("Tars.Webhooks.TimestampOutOfRange", "The webhook timestamp is outside the tolerance.");
}
