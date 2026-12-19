using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.AspNetCore.Options;
using Pottmayer.Tars.Security.Identity.Discovery;
using Pottmayer.Tars.Security.Identity.ProofOfPossession;

namespace Pottmayer.Tars.Security.Identity.AspNetCore.Endpoints;

/// <summary>Protected resource metadata (RFC 9728): how a client that knows only the resource URL finds its authorization server.</summary>
public static class ProtectedResourceEndpoints
{
    /// <summary>
    /// Maps <c>/.well-known/oauth-protected-resource</c> plus the resource's path, from <c>ProtectedResource</c> in the
    /// Identity ASP.NET Core options (<c>AddTarsIdentityAspNetCoreOptions</c>).
    /// </summary>
    /// <exception cref="InvalidOperationException"><c>ProtectedResource:Resource</c> is not set.</exception>
    public static IEndpointRouteBuilder MapTarsProtectedResourceMetadata(this IEndpointRouteBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);

        var resource = app.ServiceProvider.GetRequiredService<IOptions<IdentityAspNetCoreOptions>>().Value.ProtectedResource;
        if (string.IsNullOrEmpty(resource.Resource))
            throw new InvalidOperationException("Protected resource metadata needs ProtectedResource:Resource, the URL of this resource.");

        var document = new Dictionary<string, object>
        {
            ["resource"] = resource.Resource,
            ["authorization_servers"] = resource.AuthorizationServers,
            ["bearer_methods_supported"] = new[] { "header" },
            ["dpop_signing_alg_values_supported"] = DpopProofs.DefaultAlgorithms,
        };
        if (resource.Scopes.Count > 0)
            document["scopes_supported"] = resource.Scopes;

        app.MapGet(new Uri(MetadataUrls.ProtectedResource(resource.Resource)).AbsolutePath, () => Results.Json(document))
            .AllowAnonymous().ExcludeFromDescription();
        return app;
    }
}
