using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime.AspNetCore.DI;

/// <summary>
/// The realtime endpoints: <see cref="MapTarsServerSentEvents"/> and <see cref="MapTarsWebSocket"/> (after
/// <see cref="UseTarsRealtime"/>), behind the same authentication, user context and tenant middlewares as every other
/// endpoint. The services come from <c>Pottmayer.Tars.Web.Realtime</c> (<c>AddTarsRealtimeHub</c>, <c>AddTarsRealtimeBackplaneSubscription</c>, a backplane, a replay
/// store) and an <see cref="IHttpErrorMapper"/> from <c>Pottmayer.Tars.Web.Http</c>.
/// </summary>
public static class RealtimeAspNetCoreDI
{
    /// <summary>Accepts WebSocket requests (ASP.NET Core's WebSocket middleware).</summary>
    public static IApplicationBuilder UseTarsRealtime(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        return app.UseWebSockets();
    }

    /// <summary>
    /// Takes the access token from the <c>access_token</c> query parameter, as <c>Authorization: Bearer</c>, on requests
    /// under <paramref name="paths"/> that have no <c>Authorization</c> header. Off unless you call it (query strings end
    /// up in logs); put it before <c>UseAuthentication</c>.
    /// </summary>
    public static IApplicationBuilder UseTarsRealtimeQueryToken(this IApplicationBuilder app, params string[] paths)
    {
        ArgumentNullException.ThrowIfNull(app);
        if (paths.Length == 0)
            throw new ArgumentException("Name the realtime paths that accept a token in the query string.", nameof(paths));
        return app.Use((context, next) =>
        {
            if (paths.Any(p => context.Request.Path.StartsWithSegments(p))
                && !context.Request.Headers.ContainsKey("Authorization")
                && context.Request.Query["access_token"].ToString() is { Length: > 0 } token)
                context.Request.Headers.Authorization = $"Bearer {token}";
            return next(context);
        });
    }

    /// <summary>An event stream (Server-Sent Events) at <paramref name="pattern"/>.</summary>
    public static IEndpointConventionBuilder MapTarsServerSentEvents(
        this IEndpointRouteBuilder endpoints, string pattern, Action<RealtimeEndpointConfiguration>? configure = null)
    {
        var configuration = Configure(endpoints, configure);
        return endpoints.MapGet(pattern, context => RealtimeEndpoints.ServeEventsAsync(context, configuration));
    }

    /// <summary>A WebSocket endpoint (subprotocol <c>tars.v1</c>) at <paramref name="pattern"/>.</summary>
    public static IEndpointConventionBuilder MapTarsWebSocket(
        this IEndpointRouteBuilder endpoints, string pattern, Action<RealtimeEndpointConfiguration>? configure = null)
    {
        var configuration = Configure(endpoints, configure);
        return endpoints.MapGet(pattern, context => RealtimeEndpoints.ServeWebSocketAsync(context, configuration));
    }

    private static RealtimeEndpointConfiguration Configure(IEndpointRouteBuilder endpoints, Action<RealtimeEndpointConfiguration>? configure)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        var services = endpoints.ServiceProvider;
        if (services.GetService<RealtimeHub>() is null)
            throw new InvalidOperationException("The realtime endpoints need the hub: call AddTarsRealtimeHub.");
        if (!services.GetServices<IHostedService>().OfType<RealtimeBackplaneSubscription>().Any())
            throw new InvalidOperationException("The realtime endpoints need the hub subscribed to the backplane: call AddTarsRealtimeBackplaneSubscription.");
        if (services.GetService<IRealtimeBackplane>() is null)
            throw new InvalidOperationException("The realtime endpoints need a backplane: call AddTarsInMemoryRealtimeBackplane (one instance) or AddTarsRedisRealtimeBackplane (several), or register your own IRealtimeBackplane.");
        if (services.GetService<IRealtimeReplayStore>() is null)
            throw new InvalidOperationException("The realtime endpoints need a replay store: call AddTarsMemoryRealtimeReplayStore, or register your own IRealtimeReplayStore.");
        if (services.GetService<IHttpErrorMapper>() is null)
            throw new InvalidOperationException("The realtime endpoints need an IHttpErrorMapper: register the Tars HTTP services (Pottmayer.Tars.Web.Http).");

        var configuration = new RealtimeEndpointConfiguration();
        configure?.Invoke(configuration);
        return configuration;
    }
}
