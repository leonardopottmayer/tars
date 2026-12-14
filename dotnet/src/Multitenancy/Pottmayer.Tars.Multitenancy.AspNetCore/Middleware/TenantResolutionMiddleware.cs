using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Multitenancy.Abstractions.Resolvers;
using Pottmayer.Tars.Multitenancy.AspNetCore.Resolvers;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Extensions;

namespace Pottmayer.Tars.Multitenancy.AspNetCore.Middleware;

/// <summary>
/// ASP.NET Core middleware that runs the tenant resolver pipeline on each request
/// and sets <see cref="ITenantContextAccessor.Current"/> for downstream handlers.
/// Register with <c>app.UseTarsTenantResolution()</c>. Sources that name different tenants are refused
/// with 403 <see cref="TenantErrors.Mismatch"/>, and an endpoint marked <see cref="RequiresTenantAttribute"/>
/// answers 400 <see cref="TenantErrors.Required"/> when the request names no tenant.
/// </summary>
public sealed class TarsTenantResolutionMiddleware
{
    private readonly RequestDelegate _next;

    public TarsTenantResolutionMiddleware(RequestDelegate next)
    {
        _next = next ?? throw new ArgumentNullException(nameof(next));
    }

    public async Task InvokeAsync(
        HttpContext context,
        ITenantResolverPipeline pipeline,
        ITenantContextFactory contextFactory,
        ITenantContextAccessor accessor)
    {
        var httpData = new TenantHttpRequestData(
            context.Request.Host.Host,
            context.Request.Headers.ToDictionary(
                h => h.Key,
                h => (string?)h.Value.ToString(),
                StringComparer.OrdinalIgnoreCase));

        var items = new Dictionary<string, object?>
        {
            [TenantResolutionHttpKeys.HttpRequestData] = httpData
        };

        var request = new TenantResolutionRequest
        {
            Services = context.RequestServices,
            Principal = context.User,
            Items = items
        };

        var result = await pipeline.ResolveAsync(request, context.RequestAborted).ConfigureAwait(false);
        if (result.IsMismatch)
        {
            await RefuseAsync(context, Error.Forbidden(TenantErrors.Mismatch, "The request names different tenants.")).ConfigureAwait(false);
            return;
        }

        if (!result.IsResolved && context.GetEndpoint()?.Metadata.GetMetadata<RequiresTenantAttribute>() is not null)
        {
            await RefuseAsync(context, Error.Validation(TenantErrors.Required, "The request names no tenant.")).ConfigureAwait(false);
            return;
        }

        accessor.SetCurrent(contextFactory.Create(result));

        await _next(context).ConfigureAwait(false);
    }

    private static Task RefuseAsync(HttpContext context, Error error)
        => Result.Failure(error)
            .ToHttpResult(context.RequestServices.GetRequiredService<IHttpErrorMapper>())
            .ExecuteAsync(context);
}
