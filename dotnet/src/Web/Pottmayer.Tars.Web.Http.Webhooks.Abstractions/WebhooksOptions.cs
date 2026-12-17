namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>Webhook settings, bound from <c>Tars:Web:Http:Webhooks</c>.</summary>
public sealed class WebhooksOptions
{
    /// <summary>Default configuration section these options bind from.</summary>
    public const string SectionName = "Tars:Web:Http:Webhooks";

    /// <summary>Message reported when validation fails at startup.</summary>
    public const string ValidationErrorMessage = "Invalid WebhooksOptions: Tolerance must be positive.";

    /// <summary>How far a received webhook's timestamp may be from now, before or after. Default 5 minutes.</summary>
    public TimeSpan Tolerance { get; set; } = TimeSpan.FromMinutes(5);

    /// <summary>Whether the settings are usable.</summary>
    public bool IsValid() => Tolerance > TimeSpan.Zero;
}
