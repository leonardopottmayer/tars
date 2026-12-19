using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim.Stores;

/// <summary>In-memory <see cref="IScimUserStore"/>. For development and tests: users are lost on restart.</summary>
public sealed class InMemoryScimUserStore : IScimUserStore
{
    private readonly ConcurrentDictionary<string, ScimUser> _users = new(StringComparer.Ordinal);
    private readonly Lock _write = new();

    public Task<ScimUser?> FindAsync(string id, CancellationToken cancellationToken = default) => Task.FromResult(_users.GetValueOrDefault(id));

    public Task<ScimPage<ScimUser>> ListAsync(ScimFilter? filter, int startIndex, int count, CancellationToken cancellationToken = default)
    {
        var matches = _users.Values.Where(u => filter is null || ScimFilters.Matches(filter, u)).OrderBy(u => u.Id, StringComparer.Ordinal).ToList();
        return Task.FromResult(new ScimPage<ScimUser>(matches.Count, matches.Skip(startIndex - 1).Take(count).ToList()));
    }

    // userName stays unique the way a unique index keeps it: checked and written under one lock, so of two racing writes
    // with one userName, the second fails.
    public Task CreateAsync(ScimUser user, CancellationToken cancellationToken = default)
    {
        var same = new ScimComparison("eq", "userName", user.UserName);
        lock (_write)
        {
            if (_users.Values.Any(r => r.Id != user.Id && ScimFilters.Matches(same, r)))
                return Task.FromException(new ScimException(409, ScimErrorTypes.Uniqueness, "userName is already taken."));
            _users[user.Id] = user;
        }
        return Task.CompletedTask;
    }

    public Task ReplaceAsync(ScimUser user, CancellationToken cancellationToken = default) => CreateAsync(user, cancellationToken);

    public Task DeleteAsync(string id, CancellationToken cancellationToken = default)
    {
        _users.TryRemove(id, out _);
        return Task.CompletedTask;
    }
}
