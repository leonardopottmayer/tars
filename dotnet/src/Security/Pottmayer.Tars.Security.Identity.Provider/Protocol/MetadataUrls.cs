namespace Pottmayer.Tars.Security.Identity.Provider.Protocol;

/// <summary>Where the metadata documents of an issuer (RFC 8414, OpenID Connect Discovery) and a resource (RFC 9728) are.</summary>
public static class MetadataUrls
{
    public const string AuthorizationServerSuffix = "/.well-known/oauth-authorization-server";
    public const string OpenIdConfigurationSuffix = "/.well-known/openid-configuration";
    public const string ProtectedResourceSuffix = "/.well-known/oauth-protected-resource";

    /// <summary>RFC 8414: the well-known segment goes between the host and the issuer's path.</summary>
    public static string AuthorizationServer(string issuer) => Inserted(issuer, AuthorizationServerSuffix);

    /// <summary>OpenID Connect Discovery: the well-known segment goes after the issuer.</summary>
    public static string OpenIdConfiguration(string issuer) => issuer.TrimEnd('/') + OpenIdConfigurationSuffix;

    /// <summary>RFC 9728: the well-known segment goes between the host and the resource's path.</summary>
    public static string ProtectedResource(string resource) => Inserted(resource, ProtectedResourceSuffix);

    private static string Inserted(string url, string wellKnown)
    {
        var uri = new Uri(url, UriKind.Absolute);
        var path = uri.AbsolutePath.TrimEnd('/');
        return uri.GetLeftPart(UriPartial.Authority) + wellKnown + path;
    }
}
