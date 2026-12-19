using System.Collections.Concurrent;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim.Stores;

/// <summary>In-memory <see cref="IScimGroupStore"/>. For development and tests: groups are lost on restart.</summary>
public sealed class InMemoryScimGroupStore : IScimGroupStore
{
    private readonly ConcurrentDictionary<string, ScimGroup> _groups = new(StringComparer.Ordinal);
    private readonly Lock _write = new();

    public Task<ScimGroup?> FindAsync(string id, CancellationToken cancellationToken = default) => Task.FromResult(_groups.GetValueOrDefault(id));

    public Task<ScimPage<ScimGroup>> ListAsync(ScimFilter? filter, int startIndex, int count, CancellationToken cancellationToken = default)
    {
        var matches = _groups.Values.Where(g => filter is null || ScimFilters.Matches(filter, g)).OrderBy(g => g.Id, StringComparer.Ordinal).ToList();
        return Task.FromResult(new ScimPage<ScimGroup>(matches.Count, matches.Skip(startIndex - 1).Take(count).ToList()));
    }

    // displayName stays unique the way a unique index keeps it: checked and written under one lock, so of two racing writes
    // with one displayName, the second fails.
    public Task CreateAsync(ScimGroup group, CancellationToken cancellationToken = default)
    {
        var same = new ScimComparison("eq", "displayName", group.DisplayName);
        lock (_write)
        {
            if (_groups.Values.Any(r => r.Id != group.Id && ScimFilters.Matches(same, r)))
                return Task.FromException(new ScimException(409, ScimErrorTypes.Uniqueness, "displayName is already taken."));
            _groups[group.Id] = group;
        }
        return Task.CompletedTask;
    }

    public Task ReplaceAsync(ScimGroup group, CancellationToken cancellationToken = default) => CreateAsync(group, cancellationToken);

    public Task DeleteAsync(string id, CancellationToken cancellationToken = default)
    {
        _groups.TryRemove(id, out _);
        return Task.CompletedTask;
    }
}
