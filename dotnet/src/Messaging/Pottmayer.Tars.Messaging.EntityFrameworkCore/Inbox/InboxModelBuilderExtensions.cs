using Microsoft.EntityFrameworkCore;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

/// <summary>Adds the inbox table to a consuming module's DbContext.</summary>
public static class InboxModelBuilderExtensions
{
    /// <summary>
    /// Maps <see cref="InboxMessage"/> onto <paramref name="modelBuilder"/>. Call it from the DbContext
    /// the handlers write to, so the inbox row and their changes commit together.
    /// </summary>
    public static ModelBuilder AddTarsInbox(this ModelBuilder modelBuilder, string? schema = null, string? table = null)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        modelBuilder.ApplyConfiguration(new InboxMessageConfiguration(schema, table));
        return modelBuilder;
    }
}
