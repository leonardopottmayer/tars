namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>
/// How instances exchange messages. Every instance receives every message, its own included. In memory for one
/// instance; Redis pub/sub (<c>Pottmayer.Tars.Web.Realtime.Redis</c>) for several; or your own.
/// </summary>
public interface IRealtimeBackplane
{
    Task PublishAsync(RealtimeEnvelope envelope, CancellationToken cancellationToken = default);

    /// <summary>Starts calling <paramref name="onMessage"/> for every message published from now on.</summary>
    Task SubscribeAsync(Func<RealtimeEnvelope, Task> onMessage, CancellationToken cancellationToken = default);
}
