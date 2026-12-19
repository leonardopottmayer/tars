using System.Net;

namespace Pottmayer.Tars.Security.Identity.Provider.Protocol;

/// <summary>Redirect URIs as spec/identity-provider.md says: exact match, the port ignored only on loopback IP literals.</summary>
public static class RedirectUris
{
    /// <summary>Whether <paramref name="requested"/> matches <paramref name="registered"/>.</summary>
    public static bool Matches(string registered, string requested)
    {
        if (string.Equals(registered, requested, StringComparison.Ordinal))
            return true;

        // RFC 8252, section 7.3: a native app listens on any free port of the loopback interface.
        return IsLoopback(registered, out var r) && IsLoopback(requested, out var q)
               && r.Host == q.Host
               && string.Equals(r.PathAndQuery, q.PathAndQuery, StringComparison.Ordinal)
               && WithoutPort(registered, r) == WithoutPort(requested, q);
    }

    /// <summary>Whether a client may register <paramref name="uri"/>: https, loopback http, or a private-use scheme with a dot.</summary>
    public static bool IsRegistrable(string uri)
    {
        if (!Uri.TryCreate(uri, UriKind.Absolute, out var u) || uri.Contains('#') || uri.Contains('*'))
            return false;
        return u.Scheme switch
        {
            "https" => true,
            "http" => IsLoopback(uri, out _),
            _ => u.Scheme.Contains('.'),
        };
    }

    private static bool IsLoopback(string value, out Uri uri)
        => Uri.TryCreate(value, UriKind.Absolute, out uri!) && uri.Scheme == "http"
           && IPAddress.TryParse(uri.Host.Trim('[', ']'), out var ip) && IPAddress.IsLoopback(ip);

    private static string WithoutPort(string value, Uri uri)
        => uri.IsDefaultPort ? value : value.Replace($":{uri.Port}", string.Empty, StringComparison.Ordinal);
}
