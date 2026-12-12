using Pottmayer.Tars.Data.Abstractions.Repositories;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

/// <summary>Persistence for <see cref="InboxMessage"/>, bound to the ambient data context like any other Tars repository.</summary>
public interface IInboxRepository : IRepository
{
    /// <summary>Whether <paramref name="consumer"/> already processed <paramref name="eventId"/>.</summary>
    Task<bool> ContainsAsync(string consumer, Guid eventId, CancellationToken cancellationToken = default);

    /// <summary>Stages a row in the current context; the surrounding unit of work's commit persists it.</summary>
    Task AddAsync(InboxMessage message, CancellationToken cancellationToken = default);
}
