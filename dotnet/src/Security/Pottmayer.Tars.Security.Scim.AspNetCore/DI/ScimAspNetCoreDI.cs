using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Security.Scim.AspNetCore.Endpoints;

namespace Pottmayer.Tars.Security.Scim.AspNetCore.DI;

/// <summary>The SCIM endpoints' authorization.</summary>
public static class ScimAspNetCoreDI
{
    /// <summary>
    /// Adds the <see cref="ScimEndpoints.PolicyName"/> policy the endpoints require: an authenticated caller whose
    /// <c>scope</c> holds <c>scim</c> (an access token of the identity provider, or a token the application issues for the
    /// directory with that scope). Needs the application's authentication and <c>AddAuthorization</c>.
    /// </summary>
    public static IServiceCollection AddTarsScimAuthorizationPolicy(this IServiceCollection services)
    {
        services.Configure<AuthorizationOptions>(o => o.AddPolicy(ScimEndpoints.PolicyName, p => p
            .RequireAuthenticatedUser()
            .RequireAssertion(c => c.User.Claims
                .Where(claim => claim.Type is "scope" or "scp" or "http://schemas.microsoft.com/identity/claims/scope")
                .Any(claim => claim.Value.Split(' ').Contains(ScimEndpoints.Scope)))));
        return services;
    }
}
