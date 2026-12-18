using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime.DI;

/// <summary>
/// Realtime, one piece at a time: the hub (<see cref="AddTarsRealtimeHub"/>), its subscription to the backplane
/// (<see cref="AddTarsRealtimeBackplaneSubscription"/>), a backplane (<see cref="AddTarsInMemoryRealtimeBackplane"/>, or
/// Redis from <c>Pottmayer.Tars.Web.Realtime.Redis</c>), the store of recent messages
/// (<see cref="AddTarsMemoryRealtimeReplayStore"/>) and the handlers of WebSocket requests
/// (<see cref="AddTarsRealtimeHandler{THandler}"/>). The options come from <see cref="RealtimeOptionsDI"/>. Register your
/// own backplane or store first to replace ours. These register only their own piece: the hub and the store also need a
/// <see cref="TimeProvider"/> (<c>services.AddSingleton(TimeProvider.System)</c>) and the <c>RealtimeOptions</c>.
/// </summary>
public static class RealtimeDI
{
    /// <summary>
/// The <see cref="RealtimeHub"/>, which is also the <see cref="IRealtimePublisher"/> (the same instance). It needs a
/// <see cref="TimeProvider"/>, a backplane and a replay store.
/// </summary>
    public static IServiceCollection AddTarsRealtimeHub(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton<RealtimeHub>();
        services.TryAddSingleton<IRealtimePublisher>(sp => sp.GetRequiredService<RealtimeHub>());
        return services;
    }

    /// <summary>Subscribes the hub to the backplane when the host starts (<see cref="RealtimeBackplaneSubscription"/>).</summary>
    public static IServiceCollection AddTarsRealtimeBackplaneSubscription(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, RealtimeBackplaneSubscription>());
        return services;
    }

    /// <summary>The backplane of a single instance.</summary>
    public static IServiceCollection AddTarsInMemoryRealtimeBackplane(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton<IRealtimeBackplane, InMemoryRealtimeBackplane>();
        return services;
    }

    /// <summary>Keeps recent messages in memory for reconnects, as <c>RealtimeOptions</c> says. It needs a <see cref="TimeProvider"/>.</summary>
    public static IServiceCollection AddTarsMemoryRealtimeReplayStore(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton<IRealtimeReplayStore, MemoryRealtimeReplayStore>();
        return services;
    }

    /// <summary>Handles the WebSocket requests of <paramref name="type"/> with <typeparamref name="THandler"/> (scoped, keyed by type).</summary>
    public static IServiceCollection AddTarsRealtimeHandler<THandler>(this IServiceCollection services, string type)
        where THandler : class, IRealtimeMessageHandler
    {
        ArgumentNullException.ThrowIfNull(services);
        if (!RealtimeWire.IsValidType(type) || RealtimeWire.IsReserved(type))
            throw new ArgumentException($"'{type}' can't be handled: a message name is lowercase segments joined by dots, like 'chat.send-message', and the 'tars' area is reserved.", nameof(type));
        services.TryAddKeyedScoped<IRealtimeMessageHandler, THandler>(type);
        return services;
    }
}
