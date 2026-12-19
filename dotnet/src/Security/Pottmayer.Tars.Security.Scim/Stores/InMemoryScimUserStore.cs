using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim.Stores;

/// <summary>In-memory <see cref="IScimUserStore"/>. For development and tests: users are lost on restart.</summary>
public sealed class InMemoryScimUserStore : IScimUserStore
{
    private readonly ConcurrentDictionary<string, ScimUser> _users = new(StringComparer.Ordinal);

    public Task<ScimUser?> FindAsync(string id, CancellationToken cancellationToken = default) => Task.FromResult(_users.GetValueOrDefault(id));

    public Task<ScimPage<ScimUser>> ListAsync(ScimFilter? filter, int startIndex, int count, CancellationToken cancellationToken = default)
    {
        var matches = _users.Values.Where(u => filter is null || ScimFilters.Matches(filter, u)).OrderBy(u => u.Id, StringComparer.Ordinal).ToList();
        return Task.FromResult(new ScimPage<ScimUser>(matches.Count, matches.Skip(startIndex - 1).Take(count).ToList()));
    }

    public Task CreateAsync(ScimUser user, CancellationToken cancellationToken = default)
    {
        _users[user.Id] = user;
        return Task.CompletedTask;
    }

    public Task ReplaceAsync(ScimUser user, CancellationToken cancellationToken = default) => CreateAsync(user, cancellationToken);

    public Task DeleteAsync(string id, CancellationToken cancellationToken = default)
    {
        _users.TryRemove(id, out _);
        return Task.CompletedTask;
    }
}
