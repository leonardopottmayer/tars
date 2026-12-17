using System.Globalization;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks.Delivery;

/// <summary>
/// spec/webhooks.md's outcomes and schedule: <c>2xx</c> is delivered, <c>410</c> disables the endpoint, anything else
/// retries after the next delay of <see cref="WebhooksOptions.EffectiveSchedule"/>, or later when <c>Retry-After</c>
/// (seconds or an HTTP date) asks for it.
/// </summary>
public sealed class StandardWebhookRetryPolicy(IOptions<WebhooksOptions> options) : IWebhookRetryPolicy
{
    public WebhookOutcome Classify(int? statusCode) => statusCode switch
    {
        >= 200 and <= 299 => WebhookOutcome.Delivered,
        410 => WebhookOutcome.Disable,
        _ => WebhookOutcome.Retry,
    };

    public TimeSpan? NextDelay(int failedAttempt, string? retryAfter, DateTimeOffset failedAt)
    {
        var schedule = options.Value.EffectiveSchedule;
        if (failedAttempt < 1 || failedAttempt >= schedule.Count)
            return null;

        var delay = schedule[failedAttempt];
        var asked = RetryAfter(retryAfter, failedAt);
        return asked > delay ? asked : delay;
    }

    private static TimeSpan? RetryAfter(string? value, DateTimeOffset failedAt)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        if (long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds))
            return TimeSpan.FromSeconds(seconds);
        if (DateTimeOffset.TryParseExact(value, "r", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var date))
            return date - failedAt;
        return null; // not a Retry-After value: the schedule alone decides
    }
}
