using System.Text.RegularExpressions;

namespace Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore;

/// <summary>The parts of spec/headers.md, "Rate limits", that every implementation computes the same way (IETF draft
/// <c>draft-ietf-httpapi-ratelimit-headers-12</c>).</summary>
public static partial class RateLimitRules
{
    /// <summary>The field naming the policy and its quota.</summary>
    public const string PolicyHeaderName = "RateLimit-Policy";

    /// <summary>The field with what is left of the quota.</summary>
    public const string RateLimitHeaderName = "RateLimit";

    /// <summary>Whether a policy name is lowercase letters, digits and hyphens, starting with a letter.</summary>
    public static bool IsValidPolicyName(string? name) => name is not null && PolicyName().IsMatch(name);

    /// <summary>The Unix second the window of <paramref name="nowMs"/> starts at: the largest multiple of the window.</summary>
    public static long WindowStart(long nowMs, int windowSeconds) => nowMs / 1000 / windowSeconds * windowSeconds;

    /// <summary>The whole seconds left in the window of <paramref name="nowMs"/>, rounded up.</summary>
    public static int Reset(long nowMs, int windowSeconds)
    {
        var endMs = (WindowStart(nowMs, windowSeconds) + windowSeconds) * 1000;
        return (int)((endMs - nowMs + 999) / 1000);
    }

    /// <summary>The default partition: the user when signed in, the address otherwise; <c>-</c> for what is missing.</summary>
    public static string Partition(string? tenant, string? subject, string? address)
        => $"{Or(tenant)}:{(string.IsNullOrEmpty(subject) ? $"ip:{Or(address)}" : $"user:{subject}")}";

    /// <summary>The cache key of a counter.</summary>
    public static string CounterKey(string policy, string partition, long windowStart) => $"ratelimit:{policy}:{partition}:{windowStart}";

    /// <summary>The <c>RateLimit-Policy</c> field.</summary>
    public static string PolicyField(string policy, int quota, int windowSeconds) => $"\"{policy}\";q={quota};w={windowSeconds}";

    /// <summary>The <c>RateLimit</c> field: what is left (never below 0) and the seconds until the window ends.</summary>
    public static string RateLimitField(string policy, int quota, long count, int reset) => $"\"{policy}\";a={Math.Max(0, quota - count)};w={reset}";

    private static string Or(string? value) => string.IsNullOrEmpty(value) ? "-" : value;

    [GeneratedRegex("^[a-z][a-z0-9-]*$")]
    private static partial Regex PolicyName();
}
