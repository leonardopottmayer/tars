namespace Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

/// <summary>Webhook settings, bound from <c>Tars:Web:Http:Webhooks</c>.</summary>
public sealed class WebhooksOptions
{
    /// <summary>Default configuration section these options bind from.</summary>
    public const string SectionName = "Tars:Web:Http:Webhooks";

    /// <summary>Message reported when validation fails at startup.</summary>
    public const string ValidationErrorMessage =
        "Invalid WebhooksOptions: Tolerance, Timeout, PollingInterval, LeaseDuration and DisableEndpointAfter must be " +
        "positive, DuplicateRetention at least Tolerance, LeaseDuration longer than Timeout, BatchSize at least 1, " +
        "MaxJitter between 0 and 1, and Schedule (when set) must start at zero and hold no negative delay.";

    /// <summary>
    /// How long a processed <c>webhook-id</c> is remembered. A sender signs each retry anew, so this covers its whole
    /// retry window, not only the tolerance. Default 4 days (Standard Webhooks retries for about 3).
    /// </summary>
    public TimeSpan DuplicateRetention { get; set; } = TimeSpan.FromDays(4);

    /// <summary>The delays of spec/webhooks.md: before attempt 1, 2, ... 10.</summary>
    public static IReadOnlyList<TimeSpan> DefaultSchedule { get; } =
    [
        TimeSpan.Zero, TimeSpan.FromSeconds(5), TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(30), TimeSpan.FromHours(2),
        TimeSpan.FromHours(5), TimeSpan.FromHours(10), TimeSpan.FromHours(14), TimeSpan.FromHours(20), TimeSpan.FromHours(24),
    ];

    /// <summary>How far a received webhook's timestamp may be from now, before or after. Default 5 minutes.</summary>
    public TimeSpan Tolerance { get; set; } = TimeSpan.FromMinutes(5);

    /// <summary>The delay before each attempt, the first included; its length is the number of attempts. Null: <see cref="DefaultSchedule"/>.</summary>
    public TimeSpan[]? Schedule { get; set; }

    /// <summary>The schedule in use.</summary>
    public IReadOnlyList<TimeSpan> EffectiveSchedule => Schedule ?? DefaultSchedule;

    /// <summary>How much random delay is added to each retry, as a fraction of it. Default 0.1 (up to 10%).</summary>
    public double MaxJitter { get; set; } = 0.1;

    /// <summary>How long an attempt waits for the answer. Default 15 seconds.</summary>
    public TimeSpan Timeout { get; set; } = TimeSpan.FromSeconds(15);

    /// <summary>An endpoint whose messages kept failing this long with none delivered is disabled. Default 5 days.</summary>
    public TimeSpan DisableEndpointAfter { get; set; } = TimeSpan.FromDays(5);

    /// <summary>How often the dispatcher looks for due messages. Default 5 seconds.</summary>
    public TimeSpan PollingInterval { get; set; } = TimeSpan.FromSeconds(5);

    /// <summary>How many messages the dispatcher claims at once. Default 50.</summary>
    public int BatchSize { get; set; } = 50;

    /// <summary>How long claimed messages stay hidden from other dispatchers. Longer than a batch takes. Default 5 minutes.</summary>
    public TimeSpan LeaseDuration { get; set; } = TimeSpan.FromMinutes(5);

    /// <summary>Whether the settings are usable.</summary>
    public bool IsValid() =>
        Tolerance > TimeSpan.Zero
        && DuplicateRetention >= Tolerance
        && Timeout > TimeSpan.Zero
        && PollingInterval > TimeSpan.Zero
        && LeaseDuration > Timeout
        && DisableEndpointAfter > TimeSpan.Zero
        && BatchSize >= 1
        && MaxJitter is >= 0 and <= 1
        && (Schedule is null || (Schedule.Length > 0 && Schedule[0] == TimeSpan.Zero && Schedule.All(d => d >= TimeSpan.Zero)));
}
