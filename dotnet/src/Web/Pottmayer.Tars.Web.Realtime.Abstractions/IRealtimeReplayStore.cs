namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>The recent messages an instance keeps, so a client that reconnects with <c>Last-Event-ID</c> gets what it missed.</summary>
public interface IRealtimeReplayStore
{
    void Add(RealtimeEnvelope envelope);

    /// <summary>The messages kept after <paramref name="lastEventId"/>, oldest first.</summary>
    RealtimeReplay After(string lastEventId);
}
