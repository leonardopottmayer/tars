using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.Middleware;
using Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.Options;

namespace Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.DI;

/// <summary>
/// Idempotency-Key: register the options, put <see cref="UseTarsIdempotency"/> after authentication and tenant
/// resolution, and mark endpoints with <see cref="IdempotentAttribute"/> or <see cref="WithIdempotency{TBuilder}"/>.
/// The keys live in the registered <see cref="ICacheStore"/>: Redis when several instances serve the API.
/// </summary>
public static class IdempotencyDI
{
    /// <summary>Binds <see cref="IdempotencyOptions"/> from <c>Tars:Web:Http:Idempotency</c> and validates it at startup.</summary>
    public static OptionsBuilder<IdempotencyOptions> AddTarsIdempotencyOptions(
        this IHostApplicationBuilder builder,
        string? sectionName = null,
        Action<IdempotencyOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var ob = builder.Services
            .AddOptions<IdempotencyOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? IdempotencyOptions.SectionName))
            .Validate(o => o.IsValid(), IdempotencyOptions.ValidationErrorMessage)
            .ValidateOnStart();

        if (configure is not null)
            ob.Configure(configure);

        return ob;
    }

    /// <summary>Adds the middleware. Fails at startup when no <see cref="ICacheStore"/> is registered.</summary>
    public static IApplicationBuilder UseTarsIdempotency(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        if (app.ApplicationServices.GetService<ICacheStore>() is null)
            throw new InvalidOperationException("UseTarsIdempotency needs an ICacheStore: register Tars caching (memory or Redis) first.");
        return app.UseMiddleware<TarsIdempotencyMiddleware>();
    }

    /// <summary>Makes a minimal API endpoint (or group) honour Idempotency-Key; <paramref name="required"/> refuses a
    /// request without it.</summary>
    public static TBuilder WithIdempotency<TBuilder>(this TBuilder builder, bool required = true)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.WithMetadata(new IdempotentAttribute { Required = required });
    }
}
