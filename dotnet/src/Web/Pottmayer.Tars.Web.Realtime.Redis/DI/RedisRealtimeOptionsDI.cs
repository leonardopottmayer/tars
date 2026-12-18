using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Realtime.Redis.Options;

namespace Pottmayer.Tars.Web.Realtime.Redis.DI;

/// <summary>The options of the Redis backplane.</summary>
public static class RedisRealtimeOptionsDI
{
    /// <summary>Binds <see cref="RedisRealtimeBackplaneOptions"/> (default section <c>Tars:Web:Realtime:Redis</c>), validated at startup.</summary>
    public static OptionsBuilder<RedisRealtimeBackplaneOptions> AddTarsRedisRealtimeBackplaneOptions(
        this IHostApplicationBuilder builder,
        string sectionName = RedisRealtimeBackplaneOptions.SectionName,
        Action<RedisRealtimeBackplaneOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var ob = builder.Services.AddOptions<RedisRealtimeBackplaneOptions>()
            .Bind(builder.Configuration.GetSection(sectionName))
            .Validate(o => o.IsValid(), "Invalid Tars:Web:Realtime:Redis: Channel is required.")
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }
}
