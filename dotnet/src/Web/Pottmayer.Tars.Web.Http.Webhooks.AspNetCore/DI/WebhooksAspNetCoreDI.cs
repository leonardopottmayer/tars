using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Signatures;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.Middleware;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.DI;

/// <summary>
/// Receiving webhooks: register each source (<see cref="AddTarsWebhookSource"/>), the verifier of each scheme they use and an
/// <see cref="IWebhookDuplicateStore"/> (<c>AddTarsWebhookDuplicateStore</c>) from <c>Pottmayer.Tars.Web.Http.Webhooks</c>,
/// put <see cref="UseTarsWebhooks"/> in the pipeline, and mark the endpoints with <see cref="TarsWebhookAttribute"/> or
/// <see cref="RequireTarsWebhook{TBuilder}"/>.
/// </summary>
public static class WebhooksAspNetCoreDI
{
    /// <summary>
    /// Binds the <see cref="WebhookSourceOptions"/> named <paramref name="name"/> (default section
    /// <c>Tars:Web:Http:Webhooks:Sources:{name}</c>), validated at startup.
    /// </summary>
    public static OptionsBuilder<WebhookSourceOptions> AddTarsWebhookSource(
        this IHostApplicationBuilder builder,
        string name,
        string? sectionName = null,
        Action<WebhookSourceOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        var ob = builder.Services
            .AddOptions<WebhookSourceOptions>(name)
            .Bind(builder.Configuration.GetSection(sectionName ?? $"{WebhookSourceOptions.SectionPrefix}:{name}"))
            .Validate(o => o.IsValid(), $"Invalid webhook source '{name}': Standard Webhooks needs Keys, and EndpointId with whpk_ keys.")
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }

    /// <summary>
    /// Trusts <paramref name="keys"/> for the RFC 9421 webhooks of <paramref name="source"/> only: an
    /// <see cref="ISignatureKeyResolver"/> keyed by the source's name. Register your own keyed resolver to read them elsewhere.
    /// </summary>
    public static IServiceCollection AddTarsWebhookSourceKeys(this IServiceCollection services, string source, params IEnumerable<SignatureKey> keys)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentException.ThrowIfNullOrWhiteSpace(source);
        services.TryAddKeyedSingleton<ISignatureKeyResolver>(source, new InMemorySignatureKeyResolver(keys));
        return services;
    }

    /// <summary>Adds the middleware. Fails at startup when no <see cref="IWebhookDuplicateStore"/> is registered.</summary>
    public static IApplicationBuilder UseTarsWebhooks(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        if (app.ApplicationServices.GetService<IWebhookDuplicateStore>() is null)
            throw new InvalidOperationException("UseTarsWebhooks needs an IWebhookDuplicateStore: call AddTarsWebhookDuplicateStore (and register Tars caching), or register your own.");
        return app.UseMiddleware<TarsWebhookMiddleware>();
    }

    /// <summary>Makes a minimal API endpoint (or group) receive webhooks from <paramref name="source"/>.</summary>
    public static TBuilder RequireTarsWebhook<TBuilder>(this TBuilder builder, string source)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.WithMetadata(new TarsWebhookAttribute(source));
    }
}
