using Microsoft.EntityFrameworkCore;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Data.Relational.Repositories;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

/// <summary>EF Core <see cref="IInboxRepository"/>, on the same ambient context as the handlers' repositories.</summary>
internal sealed class InboxRepository(IDataContextAccessor accessor) : RepositoryBase(accessor), IInboxRepository
{
    private DbSet<InboxMessage> Set => DbContext.Set<InboxMessage>();

    public Task<bool> ContainsAsync(string consumer, Guid eventId, CancellationToken cancellationToken = default)
        => Set.AsNoTracking().AnyAsync(m => m.Consumer == consumer && m.EventId == eventId, cancellationToken);

    public async Task AddAsync(InboxMessage message, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(message);
        await Set.AddAsync(message, cancellationToken).ConfigureAwait(false);
    }
}
