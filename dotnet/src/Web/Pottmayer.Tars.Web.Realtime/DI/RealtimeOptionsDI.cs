using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Realtime.Options;

namespace Pottmayer.Tars.Web.Realtime.DI;

/// <summary>The options of the realtime hub, the replay store and the endpoints.</summary>
public static class RealtimeOptionsDI
{
    /// <summary>Binds <see cref="RealtimeOptions"/> (default section <c>Tars:Web:Realtime</c>), validated at startup.</summary>
    public static OptionsBuilder<RealtimeOptions> AddTarsRealtimeOptions(
        this IHostApplicationBuilder builder,
        string sectionName = RealtimeOptions.SectionName,
        Action<RealtimeOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var ob = builder.Services.AddOptions<RealtimeOptions>()
            .Bind(builder.Configuration.GetSection(sectionName))
            .Validate(o => o.IsValid(), "Invalid Tars:Web:Realtime: Heartbeat, ReplayWindow, MaxMessageBytes and SendQueueCapacity must be positive; Retry and ReplayCapacity not negative.")
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }
}
