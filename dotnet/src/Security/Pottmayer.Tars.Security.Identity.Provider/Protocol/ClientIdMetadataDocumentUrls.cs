namespace Pottmayer.Tars.Security.Identity.Provider.Protocol;

/// <summary>Which <c>client_id</c> values name a Client ID Metadata Document, and which of those are accepted.</summary>
public static class ClientIdMetadataDocumentUrls
{
    /// <summary>Whether the <c>client_id</c> is to be treated as a metadata document URL.</summary>
    public static bool IsMetadataDocumentClientId(string clientId) => clientId.StartsWith("https://", StringComparison.Ordinal);

    /// <summary>
    /// Whether the URL is accepted: absolute https, a path other than <c>/</c>, no fragment, no user info, no dot
    /// segments, the default port, at most 2048 characters.
    /// </summary>
    public static bool IsValid(string url)
    {
        if (url.Length > 2048 || !Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != "https")
            return false;
        if (url.Contains('#') || u.UserInfo.Length > 0 || !u.IsDefaultPort)
            return false;

        // Uri removes dot segments on parsing, so they are looked for in the raw path.
        var rawPath = url[(url.IndexOf('/', "https://".Length) is var i and >= 0 ? i : url.Length)..].Split('?')[0];
        if (rawPath.Length <= 1 || rawPath.Split('/').Any(segment => segment is "." or ".."))
            return false;
        return true;
    }
}
