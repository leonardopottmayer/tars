using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Realtime.Abstractions;
using Pottmayer.Tars.Web.Realtime.Options;

namespace Pottmayer.Tars.Web.Realtime;

/// <summary>Keeps the last <see cref="RealtimeOptions.ReplayCapacity"/> messages, none older than <see cref="RealtimeOptions.ReplayWindow"/>.</summary>
public sealed class MemoryRealtimeReplayStore(IOptions<RealtimeOptions> options, TimeProvider time) : IRealtimeReplayStore
{
    private readonly LinkedList<(RealtimeEnvelope Envelope, DateTimeOffset KeptAt)> _kept = new();

    public void Add(RealtimeEnvelope envelope)
    {
        lock (_kept)
        {
            _kept.AddLast((envelope, time.GetUtcNow()));
            Trim();
        }
    }

    public RealtimeReplay After(string lastEventId)
    {
        lock (_kept)
        {
            Trim();
            var newest = _kept.Last?.Value.Envelope.Message.Id;
            for (var node = _kept.Last; node is not null; node = node.Previous)
            {
                if (node.Value.Envelope.Message.Id != lastEventId)
                    continue;
                var after = new List<RealtimeEnvelope>();
                for (var next = node.Next; next is not null; next = next.Next)
                    after.Add(next.Value.Envelope);
                return new RealtimeReplay(true, after, newest);
            }
            return new RealtimeReplay(false, [], newest);
        }
    }

    private void Trim()
    {
        var oldest = time.GetUtcNow() - options.Value.ReplayWindow;
        while (_kept.First is { } first && (_kept.Count > options.Value.ReplayCapacity || first.Value.KeptAt < oldest))
            _kept.RemoveFirst();
    }
}
