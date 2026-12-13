namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;

/// <summary>Finds the <see cref="IOutboxDialect"/> of an EF Core provider. Replace it to add a database.</summary>
public interface IOutboxDialectResolver
{
    /// <summary>The dialect of <paramref name="providerName"/> (<c>DbContext.Database.ProviderName</c>), or null.</summary>
    IOutboxDialect? Resolve(string? providerName);
}
