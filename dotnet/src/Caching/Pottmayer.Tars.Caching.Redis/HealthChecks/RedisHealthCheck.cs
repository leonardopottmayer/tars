using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using StackExchange.Redis;

namespace Pottmayer.Tars.Caching.Redis.HealthChecks;

/// <summary>Readiness of Redis: a <c>PING</c> over the shared connection.</summary>
internal sealed class RedisHealthCheck(IConnectionMultiplexer redis) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        await redis.GetDatabase().PingAsync();
        return HealthCheckResult.Healthy();
    }
}

/// <summary>Registers the Redis check.</summary>
public static class RedisHealthChecksDI
{
    /// <summary>Checks the <see cref="IConnectionMultiplexer"/> registered by Tars caching answers a ping.</summary>
    public static IHealthChecksBuilder AddTarsRedisCheck(this IHealthChecksBuilder builder, string name = "redis")
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.Add(new HealthCheckRegistration(name, sp => new RedisHealthCheck(sp.GetRequiredService<IConnectionMultiplexer>()), null, null));
    }
}
