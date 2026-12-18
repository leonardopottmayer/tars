using System.Collections.Concurrent;
using System.Threading.Channels;
using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime;

/// <summary>
/// A connection held by this instance: the hub writes the frames for it into a bounded queue that the transport reads.
/// Disposing it removes it from the hub.
/// </summary>
public sealed class RealtimeConnection : IRealtimeConnection, IDisposable
{
    private readonly ConcurrentDictionary<string, byte> _groups = new(StringComparer.Ordinal);
    private readonly Channel<RealtimeFrame> _frames;
    private readonly Func<RealtimeMessage, string> _format;
    private readonly CancellationTokenSource _closed = new();
    private readonly Action<RealtimeConnection> _remove;

    internal RealtimeConnection(string? tenant, string? user, Func<RealtimeMessage, string> format, int capacity, Action<RealtimeConnection> remove)
    {
        Tenant = tenant;
        User = user;
        _format = format;
        _remove = remove;
        _frames = Channel.CreateBounded<RealtimeFrame>(new BoundedChannelOptions(capacity) { SingleReader = true });
    }

    public string Id { get; } = Guid.NewGuid().ToString();
    public string? Tenant { get; }
    public string? User { get; }

    /// <summary>The frames to write, in order.</summary>
    public ChannelReader<RealtimeFrame> Frames => _frames.Reader;

    /// <summary>Cancelled when the connection fell too far behind: the transport ends it.</summary>
    public CancellationToken Closed => _closed.Token;

    public bool IsInGroup(string group) => _groups.ContainsKey(group);

    public void Join(string group)
    {
        ArgumentException.ThrowIfNullOrEmpty(group);
        _groups.TryAdd(group, 0);
    }

    public void Leave(string group) => _groups.TryRemove(group, out _);

    /// <summary>Queues a message, formatted for this transport.</summary>
    public void Send(RealtimeMessage message) => Queue(new RealtimeFrame(message.Id, _format(message)));

    /// <summary>Queues a frame as is (a WebSocket reply).</summary>
    public void SendFrame(string text) => Queue(new RealtimeFrame(null, text));

    private void Queue(RealtimeFrame frame)
    {
        if (!_frames.Writer.TryWrite(frame))
            _closed.Cancel();
    }

    public void Dispose()
    {
        _remove(this);
        _frames.Writer.TryComplete();
    }
}
