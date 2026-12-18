using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime;

/// <summary>The backplane of a single instance: a published message is delivered straight to this instance.</summary>
public sealed class InMemoryRealtimeBackplane : IRealtimeBackplane
{
    private volatile Func<RealtimeEnvelope, Task>[] _subscribers = [];

    public async Task PublishAsync(RealtimeEnvelope envelope, CancellationToken cancellationToken = default)
    {
        foreach (var subscriber in _subscribers)
            await subscriber(envelope);
    }

    public Task SubscribeAsync(Func<RealtimeEnvelope, Task> onMessage, CancellationToken cancellationToken = default)
    {
        lock (this)
            _subscribers = [.. _subscribers, onMessage];
        return Task.CompletedTask;
    }
}
