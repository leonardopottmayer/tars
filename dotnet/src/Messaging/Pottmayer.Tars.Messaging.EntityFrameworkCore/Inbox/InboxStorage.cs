namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

/// <summary>
/// Where the inbox table lives. Shared by the EF configuration and the DDL script so the mapping and
/// the migration can never drift on table or column names.
/// </summary>
public static class InboxStorage
{
    /// <summary>Default table name. Prefixed <c>tars_</c> so it reads as framework plumbing next to domain tables.</summary>
    public const string DefaultTable = "tars_inbox_message";

    public const string ConsumerColumn = "consumer";
    public const string EventIdColumn = "event_id";
    public const string EventTypeColumn = "event_type";
    public const string ProcessedAtColumn = "processed_at";
}
