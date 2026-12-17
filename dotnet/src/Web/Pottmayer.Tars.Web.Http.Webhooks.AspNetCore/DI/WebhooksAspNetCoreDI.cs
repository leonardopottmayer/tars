using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.Middleware;

namespace Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.DI;

/// <summary>
/// Receiving webhooks: register each source (<c>AddTarsWebhookSource</c>), the verifier of each scheme they use and an
/// <see cref="IWebhookDuplicateStore"/> (<c>AddTarsWebhookDuplicateStore</c>) from <c>Pottmayer.Tars.Web.Http.Webhooks</c>,
/// put <see cref="UseTarsWebhooks"/> in the pipeline, and mark the endpoints with <see cref="TarsWebhookAttribute"/> or
/// <see cref="RequireTarsWebhook{TBuilder}"/>.
/// </summary>
public static class WebhooksAspNetCoreDI
{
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
