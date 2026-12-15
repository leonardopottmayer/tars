using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.Middleware;
using Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.Options;

namespace Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.DI;

/// <summary>
/// Rate limits: declare the policies, put <see cref="UseTarsRateLimiting"/> after authentication and tenant resolution,
/// and put endpoints under a policy with <see cref="TarsRateLimitAttribute"/> or <see cref="RequireTarsRateLimit{TBuilder}"/>.
/// The counters live in the registered <see cref="ICacheStore"/>: Redis when several instances serve the API.
/// </summary>
public static class RateLimitingDI
{
    /// <summary>Binds <see cref="RateLimitingOptions"/> from <c>Tars:Web:Http:RateLimiting</c> and validates it at
    /// startup; <paramref name="configure"/> adds policies or partitions in code.</summary>
    public static OptionsBuilder<RateLimitingOptions> AddTarsRateLimitingOptions(
        this IHostApplicationBuilder builder,
        string? sectionName = null,
        Action<RateLimitingOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var ob = builder.Services
            .AddOptions<RateLimitingOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? RateLimitingOptions.SectionName));

        if (configure is not null)
            ob.Configure(configure);

        return ob.Validate(o => o.IsValid(), RateLimitingOptions.ValidationErrorMessage).ValidateOnStart();
    }

    /// <summary>Adds the middleware. Fails at startup when no <see cref="ICacheStore"/> is registered.</summary>
    public static IApplicationBuilder UseTarsRateLimiting(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        if (app.ApplicationServices.GetService<ICacheStore>() is null)
            throw new InvalidOperationException("UseTarsRateLimiting needs an ICacheStore: register Tars caching (memory or Redis) first.");
        return app.UseMiddleware<TarsRateLimitingMiddleware>();
    }

    /// <summary>Puts a minimal API endpoint (or group) under the named policy.</summary>
    public static TBuilder RequireTarsRateLimit<TBuilder>(this TBuilder builder, string policy)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentException.ThrowIfNullOrWhiteSpace(policy);
        return builder.WithMetadata(new TarsRateLimitAttribute(policy));
    }
}
