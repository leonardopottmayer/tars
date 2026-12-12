using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

/// <summary>
/// EF Core mapping for <see cref="InboxMessage"/>. Apply it on the consuming module's DbContext, the one
/// its handlers write to, so the inbox row joins their transaction.
/// </summary>
/// <param name="schema">Schema to place the table in, or <c>null</c> for the provider default.</param>
/// <param name="table">Table name, or <c>null</c> for <see cref="InboxStorage.DefaultTable"/>.</param>
public sealed class InboxMessageConfiguration(string? schema = null, string? table = null)
    : IEntityTypeConfiguration<InboxMessage>
{
    public void Configure(EntityTypeBuilder<InboxMessage> builder)
    {
        builder.ToTable(table ?? InboxStorage.DefaultTable, schema);

        // The key is the guarantee: two deliveries racing past the existence check cannot both commit.
        builder.HasKey(m => new { m.Consumer, m.EventId });
        builder.Property(m => m.Consumer).HasColumnName(InboxStorage.ConsumerColumn);
        builder.Property(m => m.EventId).HasColumnName(InboxStorage.EventIdColumn);
        builder.Property(m => m.EventType).HasColumnName(InboxStorage.EventTypeColumn).IsRequired();
        builder.Property(m => m.ProcessedAt).HasColumnName(InboxStorage.ProcessedAtColumn);
        builder.HasIndex(m => m.ProcessedAt).HasDatabaseName("ix_" + (table ?? InboxStorage.DefaultTable) + "_processed_at");
    }
}
