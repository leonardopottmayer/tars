namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>A client connected to this instance, over Server-Sent Events or WebSocket.</summary>
public interface IRealtimeConnection
{
    string Id { get; }

    /// <summary>The tenant resolved when it connected, if any.</summary>
    string? Tenant { get; }

    /// <summary>The user (the token's <c>sub</c>) when it connected, if any.</summary>
    string? User { get; }

    bool IsInGroup(string group);

    void Join(string group);

    void Leave(string group);
}
