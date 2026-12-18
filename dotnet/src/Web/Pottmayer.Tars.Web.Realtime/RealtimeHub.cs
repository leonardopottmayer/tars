using System.Collections.Concurrent;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Realtime.Abstractions;
using Pottmayer.Tars.Web.Realtime.Options;

namespace Pottmayer.Tars.Web.Realtime;

/// <summary>
/// The connections this instance holds, and the publisher: a message goes out through the backplane, and every message
/// the backplane delivers (this instance's own included) is kept for reconnects and written to the connections it reaches.
/// </summary>
public sealed class RealtimeHub(
    IRealtimeBackplane backplane,
    IRealtimeReplayStore replay,
    IOptions<RealtimeOptions> options,
    TimeProvider time) : IRealtimePublisher
{
    private readonly ConcurrentDictionary<string, RealtimeConnection> _connections = new(StringComparer.Ordinal);

    public async Task<RealtimeMessage> PublishAsync(
        RealtimeTarget target,
        string type,
        object? data,
        int version = 1,
        string? id = null,
        DateTimeOffset? timestamp = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(target);
        if (!RealtimeWire.IsValidType(type))
            throw new ArgumentException($"'{type}' is not a message name (spec/events.md): lowercase segments joined by dots, like 'orders.order-paid'.", nameof(type));
        ArgumentOutOfRangeException.ThrowIfLessThan(version, 1);

        var message = new RealtimeMessage(
            id ?? Guid.NewGuid().ToString(),
            type,
            version,
            timestamp ?? time.GetUtcNow(),
            data is null ? null : JsonSerializer.SerializeToElement(data, options.Value.SerializerOptions));
        await backplane.PublishAsync(new RealtimeEnvelope(target, message), cancellationToken);
        return message;
    }

    /// <summary>Called for every message the backplane delivers.</summary>
    public Task DeliverAsync(RealtimeEnvelope envelope)
    {
        replay.Add(envelope);
        foreach (var connection in _connections.Values)
        {
            if (envelope.Target.Matches(connection))
                connection.Send(envelope.Message);
        }
        return Task.CompletedTask;
    }

    /// <summary>Opens a connection: from now on it receives the messages it matches, formatted with <paramref name="format"/>.</summary>
    public RealtimeConnection Connect(string? tenant, string? user, Func<RealtimeMessage, string> format)
    {
        var connection = new RealtimeConnection(tenant, user, format, options.Value.SendQueueCapacity, c => _connections.TryRemove(c.Id, out _));
        _connections[connection.Id] = connection;
        return connection;
    }

    /// <summary>
    /// What a connection that reconnects with <paramref name="lastEventId"/> is sent first: the kept messages after it that
    /// it matches, or (<c>Reset</c> not <c>null</c>) a <c>tars.reset</c> when this instance did not keep that id.
    /// </summary>
    public (IReadOnlyList<RealtimeMessage> Messages, RealtimeMessage? Reset, string? ResetId) Replay(IRealtimeConnection connection, string lastEventId)
    {
        var kept = replay.After(lastEventId);
        if (!kept.Found)
            return ([], RealtimeWire.Reset(kept.NewestId, time.GetUtcNow()), kept.NewestId);
        return (kept.Messages.Where(e => e.Target.Matches(connection)).Select(e => e.Message).ToList(), null, null);
    }
}
