namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

/// <summary>
/// One event a consumer has already processed, written in the same transaction as the consumer's own
/// changes. A redelivered event finds its row and is skipped; a failed one rolls the row back with
/// everything else, so it is processed again.
/// </summary>
public sealed class InboxMessage
{
    /// <summary>The consumer: by default the handler type's full name.</summary>
    public string Consumer { get; private set; } = default!;

    /// <summary>The event id, the deduplication key.</summary>
    public Guid EventId { get; private set; }

    /// <summary>The event name, for inspection.</summary>
    public string EventType { get; private set; } = default!;

    /// <summary>When the consumer processed it.</summary>
    public DateTimeOffset ProcessedAt { get; private set; }

    private InboxMessage() { }

    /// <summary>Records that <paramref name="consumer"/> processed the event.</summary>
    public static InboxMessage Record(string consumer, Guid eventId, string eventType, DateTimeOffset processedAt)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(consumer);
        ArgumentException.ThrowIfNullOrWhiteSpace(eventType);

        return new InboxMessage { Consumer = consumer, EventId = eventId, EventType = eventType, ProcessedAt = processedAt };
    }
}
