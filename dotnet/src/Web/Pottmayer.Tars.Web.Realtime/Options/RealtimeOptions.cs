using System.Text.Json;

namespace Pottmayer.Tars.Web.Realtime.Options;

/// <summary>Realtime (spec/realtime.md), bound from <c>Tars:Web:Realtime</c>.</summary>
public sealed class RealtimeOptions
{
    public const string SectionName = "Tars:Web:Realtime";

    /// <summary>A heartbeat (SSE comment, WebSocket ping) after this long without a frame. Default 15 s.</summary>
    public TimeSpan Heartbeat { get; set; } = TimeSpan.FromSeconds(15);

    /// <summary>The reconnection delay an event stream tells the client (<c>retry:</c>). Default 3 s.</summary>
    public TimeSpan Retry { get; set; } = TimeSpan.FromSeconds(3);

    /// <summary>How many recent messages are kept for reconnects. Default 1000; 0 keeps none.</summary>
    public int ReplayCapacity { get; set; } = 1000;

    /// <summary>How long a message is kept for reconnects. Default 5 minutes.</summary>
    public TimeSpan ReplayWindow { get; set; } = TimeSpan.FromMinutes(5);

    /// <summary>The largest WebSocket message a client may send, in bytes. Default 64 KiB.</summary>
    public int MaxMessageBytes { get; set; } = 64 * 1024;

    /// <summary>
    /// How many messages may wait to be written to one connection. A connection that falls this far behind is closed,
    /// and reconnects (and replays) instead of silently losing messages. Default 1024.
    /// </summary>
    public int SendQueueCapacity { get; set; } = 1024;

    /// <summary>How the publisher serializes <c>data</c>. Default: the web defaults (camelCase).</summary>
    public JsonSerializerOptions SerializerOptions { get; set; } = new(JsonSerializerDefaults.Web);

    public bool IsValid()
        => Heartbeat > TimeSpan.Zero && Retry >= TimeSpan.Zero && ReplayCapacity >= 0 && ReplayWindow > TimeSpan.Zero
           && MaxMessageBytes > 0 && SendQueueCapacity > 0;
}
