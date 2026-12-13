namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;

/// <summary>The default resolver: the dialects of <see cref="OutboxDialects"/>.</summary>
internal sealed class OutboxDialectResolver : IOutboxDialectResolver
{
    public IOutboxDialect? Resolve(string? providerName) => OutboxDialects.For(providerName);
}
