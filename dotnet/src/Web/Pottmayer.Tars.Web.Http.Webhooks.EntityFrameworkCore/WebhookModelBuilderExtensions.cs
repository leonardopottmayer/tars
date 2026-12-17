using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using S = Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore.WebhookStorage;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>Adds the webhook tables to the DbContext of the module that publishes, so messages join its transaction.</summary>
public static class WebhookModelBuilderExtensions
{
    private static readonly ValueConverter<WebhookScheme, string> SchemeConverter = new(
        v => v == WebhookScheme.HttpSignatures ? "http-signatures" : "standard-webhooks",
        v => v == "http-signatures" ? WebhookScheme.HttpSignatures : WebhookScheme.StandardWebhooks);

    private static readonly ValueConverter<WebhookMessageStatus, string> StatusConverter = new(
        v => v == WebhookMessageStatus.Delivered ? "delivered" : v == WebhookMessageStatus.Failed ? "failed" : "pending",
        v => v == "delivered" ? WebhookMessageStatus.Delivered : v == "failed" ? WebhookMessageStatus.Failed : WebhookMessageStatus.Pending);

    /// <summary>Maps <see cref="WebhookEndpoint"/> and <see cref="WebhookMessage"/>. Call it from <c>OnModelCreating</c>.</summary>
    public static ModelBuilder AddTarsWebhooks(this ModelBuilder modelBuilder, string? schema = null)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);

        modelBuilder.Entity<WebhookEndpoint>(b =>
        {
            b.ToTable(S.EndpointTable, schema);
            b.HasKey(e => e.Id);
            b.Property(e => e.Id).HasColumnName(S.IdColumn).ValueGeneratedNever();
            b.Property(e => e.Owner).HasColumnName(S.OwnerColumn);
            b.Property(e => e.Url).HasColumnName(S.UrlColumn).IsRequired();
            b.Property(e => e.Scheme).HasColumnName(S.SchemeColumn).HasConversion(SchemeConverter);
            b.Property<string>("EventTypeList").HasColumnName(S.EventTypesColumn).IsRequired();
            b.Ignore(e => e.EventTypes);
            b.Ignore(e => e.IsEnabled);
            b.Property(e => e.ProtectedSecret).HasColumnName(S.ProtectedSecretColumn).IsRequired();
            b.Property(e => e.KeyId).HasColumnName(S.KeyIdColumn);
            b.Property(e => e.Algorithm).HasColumnName(S.AlgorithmColumn);
            b.Property(e => e.CreatedAt).HasColumnName(S.CreatedAtColumn);
            b.Property(e => e.DisabledAt).HasColumnName(S.DisabledAtColumn);
            b.Property(e => e.FailingSince).HasColumnName(S.FailingSinceColumn);
            b.HasIndex(e => e.Owner).HasDatabaseName($"ix_{S.EndpointTable}_owner");
        });

        modelBuilder.Entity<WebhookMessage>(b =>
        {
            b.ToTable(S.MessageTable, schema);
            b.HasKey(m => m.Id);
            b.Property(m => m.Id).HasColumnName(S.IdColumn).ValueGeneratedNever();
            b.Property(m => m.EndpointId).HasColumnName(S.EndpointIdColumn);
            b.Property(m => m.WebhookId).HasColumnName(S.WebhookIdColumn);
            b.Property(m => m.EventType).HasColumnName(S.EventTypeColumn).IsRequired();
            b.Property(m => m.Body).HasColumnName(S.BodyColumn).IsRequired();
            b.Property(m => m.Status).HasColumnName(S.StatusColumn).HasConversion(StatusConverter);
            b.Property(m => m.Attempts).HasColumnName(S.AttemptsColumn);
            b.Property(m => m.CreatedAt).HasColumnName(S.CreatedAtColumn);
            b.Property(m => m.NextAttemptAt).HasColumnName(S.NextAttemptAtColumn);
            b.Property(m => m.DeliveredAt).HasColumnName(S.DeliveredAtColumn);
            b.Property(m => m.LastStatusCode).HasColumnName(S.LastStatusCodeColumn);
            b.Property(m => m.LastError).HasColumnName(S.LastErrorColumn);
            b.HasOne<WebhookEndpoint>().WithMany().HasForeignKey(m => m.EndpointId).OnDelete(DeleteBehavior.Cascade);
            // The same event never goes twice to one endpoint.
            b.HasIndex(m => new { m.EndpointId, m.WebhookId }).IsUnique().HasDatabaseName($"ux_{S.MessageTable}_endpoint_webhook");
            b.HasIndex(m => new { m.NextAttemptAt, m.Id }).HasDatabaseName($"ix_{S.MessageTable}_due");
            b.HasIndex(m => m.DeliveredAt).HasDatabaseName($"ix_{S.MessageTable}_delivered");
        });

        return modelBuilder;
    }
}
