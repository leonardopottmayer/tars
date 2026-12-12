using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Jwt;
using Pottmayer.Tars.Security.Identity.Options;

namespace Pottmayer.Tars.Security.Identity.AspNetCore.Endpoints;

/// <summary>
/// OpenID Connect Discovery and the JWK Set, so a service that did not issue a token can verify it
/// knowing only the issuer URL.
/// </summary>
public static class IdentityDiscoveryEndpoints
{
    /// <summary>The discovery document's path, relative to the issuer.</summary>
    public const string DiscoveryPath = "/.well-known/openid-configuration";

    /// <summary>The JWK Set's path, relative to the issuer.</summary>
    public const string JwksPath = "/.well-known/jwks.json";

    /// <summary>
    /// Maps <c>{iss}/.well-known/openid-configuration</c> and <c>{iss}/.well-known/jwks.json</c> under the
    /// issuer URL's path.
    /// </summary>
    /// <exception cref="InvalidOperationException">
    /// The algorithm is HS256 (publishing the secret would let anyone issue tokens), or the issuer is not
    /// an absolute http(s) URL.
    /// </exception>
    public static IEndpointRouteBuilder MapTarsIdentityDiscoveryEndpoints(this IEndpointRouteBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);

        var jwt = app.ServiceProvider.GetRequiredService<IOptions<SecurityIdentityOptions>>().Value.Jwt;

        if (jwt.Algorithm != JwtAlgorithms.ES256)
            throw new InvalidOperationException(
                $"Discovery needs an asymmetric algorithm; Jwt:Algorithm is {jwt.Algorithm}. Whoever can verify an HS256 token could also issue one.");

        if (!Uri.TryCreate(jwt.Issuer, UriKind.Absolute, out var issuer) || (issuer.Scheme != Uri.UriSchemeHttps && issuer.Scheme != Uri.UriSchemeHttp))
            throw new InvalidOperationException($"Discovery needs Jwt:Issuer to be an absolute URL; it is '{jwt.Issuer}'.");

        var issuerUrl = jwt.Issuer.TrimEnd('/');
        var basePath = issuer.AbsolutePath.TrimEnd('/');

        var document = new Dictionary<string, object>
        {
            ["issuer"] = jwt.Issuer,
            ["jwks_uri"] = issuerUrl + JwksPath,
        };

        app.MapGet(basePath + DiscoveryPath, () => Results.Json(document)).AllowAnonymous().ExcludeFromDescription();
        app.MapGet(basePath + JwksPath, (IOptionsMonitor<SecurityIdentityOptions> options) =>
                Results.Json(new { keys = JwtKeys.PublicJwks(options.CurrentValue.Jwt) }, contentType: "application/jwk-set+json"))
            .AllowAnonymous().ExcludeFromDescription();

        return app;
    }
}
