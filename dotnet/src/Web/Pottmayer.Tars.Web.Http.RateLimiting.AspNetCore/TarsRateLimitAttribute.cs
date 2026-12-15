namespace Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore;

/// <summary>
/// Puts an endpoint under a rate limit policy declared in <c>RateLimitingOptions</c>. On a controller or action, or
/// through <c>RequireTarsRateLimit("name")</c> on a minimal API endpoint. Needs <c>UseTarsRateLimiting()</c>.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class TarsRateLimitAttribute(string policy) : Attribute
{
    /// <summary>The name of the policy.</summary>
    public string Policy { get; } = policy;
}
