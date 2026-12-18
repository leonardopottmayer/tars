namespace Pottmayer.Tars.Web.Realtime.Redis.Options;

/// <summary>The Redis backplane, bound from <c>Tars:Web:Realtime:Redis</c>.</summary>
public sealed class RedisRealtimeBackplaneOptions
{
    public const string SectionName = "Tars:Web:Realtime:Redis";

    /// <summary>The pub/sub channel every instance publishes to and subscribes on. Default <c>tars:realtime</c>.</summary>
    public string Channel { get; set; } = "tars:realtime";

    public bool IsValid() => !string.IsNullOrWhiteSpace(Channel);
}
