namespace Pottmayer.Tars.Security.Authorization;

/// <summary>
/// Matches permission keys against grant patterns: <c>*</c>, a prefix wildcard ending in <c>.*</c>,
/// or an exact key.
/// </summary>
public static class PermissionPatterns
{
    /// <summary>Whether <paramref name="key"/> is covered by <paramref name="pattern"/>.</summary>
    public static bool Matches(string pattern, string key)
    {
        if (pattern == "*")
            return true;

        if (pattern.EndsWith(".*", StringComparison.Ordinal))
            return key.AsSpan().StartsWith(pattern.AsSpan(0, pattern.Length - 1), StringComparison.Ordinal);

        return string.Equals(pattern, key, StringComparison.Ordinal);
    }

    /// <summary>
    /// Whether <paramref name="key"/> is a valid permission key: exactly three segments,
    /// <c>module.resource.action</c>, none of them blank or containing <c>*</c>.
    /// </summary>
    public static bool IsValidKey(string? key)
    {
        if (key is null)
            return false;

        var segments = key.Split('.');
        return segments.Length == 3 && segments.All(s => !string.IsNullOrWhiteSpace(s) && !s.Contains('*'));
    }

    /// <summary>
    /// Whether <paramref name="key"/> is granted: some allowed pattern covers it and no denied pattern
    /// does. A deny wins over any allow, including <c>*</c>.
    /// </summary>
    public static bool IsGranted(string key, IEnumerable<string> allowed, IEnumerable<string> denied)
        => allowed.Any(p => Matches(p, key)) && !denied.Any(p => Matches(p, key));
}
