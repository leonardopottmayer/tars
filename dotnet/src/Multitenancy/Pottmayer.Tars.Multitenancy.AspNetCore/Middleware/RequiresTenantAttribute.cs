using Microsoft.AspNetCore.Builder;
using Pottmayer.Tars.Multitenancy.Abstractions.Resolvers;

namespace Pottmayer.Tars.Multitenancy.AspNetCore.Middleware;

/// <summary>
/// Marks an endpoint that needs a tenant: without one, the tenant middleware answers 400
/// <see cref="TenantErrors.Required"/>. On a controller or action, or with
/// <see cref="RequiresTenantEndpointExtensions.RequireTenant{TBuilder}"/> on a minimal API endpoint or group.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class RequiresTenantAttribute : Attribute;

/// <summary>Marks minimal API endpoints with <see cref="RequiresTenantAttribute"/>.</summary>
public static class RequiresTenantEndpointExtensions
{
    /// <summary>The endpoint answers 400 <see cref="TenantErrors.Required"/> when the request names no tenant.</summary>
    public static TBuilder RequireTenant<TBuilder>(this TBuilder builder) where TBuilder : IEndpointConventionBuilder
        => builder.WithMetadata(new RequiresTenantAttribute());
}
