namespace Pottmayer.Tars.Security.Scim.Abstractions;

/// <summary>
/// Where the application keeps the users a directory provisions. <c>ListAsync</c> answers a filter already parsed and
/// checked; <c>ScimFilters.Matches</c> evaluates one in memory, and a database store translates at least the
/// comparisons directories send (<c>userName eq</c>, <c>externalId eq</c>).
/// </summary>
public interface IScimUserStore
{
    Task<ScimUser?> FindAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>The users matching <paramref name="filter"/> (null: all), <paramref name="count"/> from the 1-based <paramref name="startIndex"/>.</summary>
    Task<ScimPage<ScimUser>> ListAsync(ScimFilter? filter, int startIndex, int count, CancellationToken cancellationToken = default);

    Task CreateAsync(ScimUser user, CancellationToken cancellationToken = default);

    /// <summary>Stores the new state. When <c>Active</c> turns false, the application ends the user's sessions and refresh tokens.</summary>
    Task ReplaceAsync(ScimUser user, CancellationToken cancellationToken = default);

    /// <summary>Deletes or only deactivates the user: the application decides.</summary>
    Task DeleteAsync(string id, CancellationToken cancellationToken = default);
}

/// <summary>Where the application keeps the groups a directory provisions. See <see cref="IScimUserStore"/> for filters.</summary>
public interface IScimGroupStore
{
    Task<ScimGroup?> FindAsync(string id, CancellationToken cancellationToken = default);

    Task<ScimPage<ScimGroup>> ListAsync(ScimFilter? filter, int startIndex, int count, CancellationToken cancellationToken = default);

    Task CreateAsync(ScimGroup group, CancellationToken cancellationToken = default);

    Task ReplaceAsync(ScimGroup group, CancellationToken cancellationToken = default);

    Task DeleteAsync(string id, CancellationToken cancellationToken = default);
}
