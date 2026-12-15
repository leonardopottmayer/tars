using Microsoft.AspNetCore.Http;

namespace Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.Options;

/// <summary>The rate limit policies, by name.</summary>
public sealed class RateLimitingOptions
{
    /// <summary>Default configuration section these options bind from.</summary>
    public const string SectionName = "Tars:Web:Http:RateLimiting";

    /// <summary>Message reported when validation fails at startup.</summary>
    public const string ValidationErrorMessage =
        "Invalid RateLimitingOptions: each policy needs a name of lowercase letters, digits and hyphens starting with a letter, and a positive Quota and Window.";

    /// <summary>The policies, by name (<c>login</c>, <c>api</c>).</summary>
    public Dictionary<string, RateLimitPolicyOptions> Policies { get; set; } = [];

    /// <summary>Whether every policy is well formed.</summary>
    public bool IsValid() => Policies.All(p => RateLimitRules.IsValidPolicyName(p.Key) && p.Value.Quota > 0 && p.Value.Window > 0);
}

/// <summary>One policy: at most <see cref="Quota"/> requests per <see cref="Window"/> seconds, per partition.</summary>
public sealed class RateLimitPolicyOptions
{
    /// <summary>Requests allowed per window.</summary>
    public int Quota { get; set; }

    /// <summary>The window, in whole seconds.</summary>
    public int Window { get; set; }

    /// <summary>Who counts together; by default the tenant and the user, or the address when anonymous. Set in code.</summary>
    public Func<HttpContext, string>? Partition { get; set; }
}
