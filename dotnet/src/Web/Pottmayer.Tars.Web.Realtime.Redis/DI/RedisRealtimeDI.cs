using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime.Redis.DI;

/// <summary>
/// The Redis backplane. It uses the registered <c>IConnectionMultiplexer</c> (<c>AddTarsRedisConnectionMultiplexer</c>
/// from <c>Pottmayer.Tars.Caching.Redis</c>, or your own); its options come from <see cref="RedisRealtimeOptionsDI"/>.
/// </summary>
public static class RedisRealtimeDI
{
    /// <summary>Registers <see cref="RedisRealtimeBackplane"/> as the <see cref="IRealtimeBackplane"/>.</summary>
    public static IServiceCollection AddTarsRedisRealtimeBackplane(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton<IRealtimeBackplane, RedisRealtimeBackplane>();
        return services;
    }
}
