namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>Publishes a message to the connections a target reaches, on every instance.</summary>
public interface IRealtimePublisher
{
    /// <summary>Serializes <paramref name="data"/> and publishes the message through the backplane.</summary>
    /// <param name="id">The message id; a new UUID when <c>null</c>. Pass the event id when publishing an event.</param>
    /// <param name="timestamp">When the fact happened; now when <c>null</c>.</param>
    Task<RealtimeMessage> PublishAsync(
        RealtimeTarget target,
        string type,
        object? data,
        int version = 1,
        string? id = null,
        DateTimeOffset? timestamp = null,
        CancellationToken cancellationToken = default);
}
