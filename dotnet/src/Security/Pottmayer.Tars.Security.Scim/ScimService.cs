using System.Text.Json.Nodes;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim;

/// <summary>
/// The SCIM service provider of spec/scim.md over the application's stores: JSON in, JSON out, errors as
/// <see cref="ScimException"/>. <paramref name="baseUrl"/> arguments are the SCIM base URL, for <c>meta.location</c>.
/// </summary>
public sealed class ScimService(IScimUserStore users, IScimGroupStore groups, TimeProvider time)
{
    public const int DefaultCount = 100;
    public const int MaxResults = 1000;

    public async Task<JsonObject> GetUserAsync(string id, string baseUrl, CancellationToken cancellationToken = default)
        => await UserJsonAsync(await FindUserAsync(id, cancellationToken).ConfigureAwait(false), baseUrl, cancellationToken).ConfigureAwait(false);

    public async Task<JsonObject> ListUsersAsync(string? filter, int? startIndex, int? count, string baseUrl, CancellationToken cancellationToken = default)
    {
        var (tree, start, take) = Query(filter, startIndex, count, ScimResourceKind.User);
        var page = await users.ListAsync(tree, start, take, cancellationToken).ConfigureAwait(false);
        var resources = new List<JsonObject>();
        foreach (var user in page.Resources)
            resources.Add(await UserJsonAsync(user, baseUrl, cancellationToken).ConfigureAwait(false));
        return ListResponse(page.TotalResults, start, resources);
    }

    public async Task<JsonObject> CreateUserAsync(JsonNode? body, string baseUrl, CancellationToken cancellationToken = default)
    {
        var now = time.GetUtcNow();
        var user = ScimJson.ToUser(Object(body), Guid.CreateVersion7().ToString(), now, now);
        await EnsureUniqueUserNameAsync(user, cancellationToken).ConfigureAwait(false);
        await users.CreateAsync(user, cancellationToken).ConfigureAwait(false);
        return await UserJsonAsync(user, baseUrl, cancellationToken).ConfigureAwait(false);
    }

    public async Task<JsonObject> ReplaceUserAsync(string id, JsonNode? body, string baseUrl, CancellationToken cancellationToken = default)
    {
        var current = await FindUserAsync(id, cancellationToken).ConfigureAwait(false);
        return await SaveUserAsync(ScimJson.ToUser(Object(body), id, current.Created, time.GetUtcNow()), baseUrl, cancellationToken).ConfigureAwait(false);
    }

    public async Task<JsonObject> PatchUserAsync(string id, JsonNode? body, string baseUrl, CancellationToken cancellationToken = default)
    {
        var current = await FindUserAsync(id, cancellationToken).ConfigureAwait(false);
        var patched = ScimPatch.Apply(ScimJson.ToJson(current, null), body, ScimResourceKind.User);
        return await SaveUserAsync(ScimJson.ToUser(patched, id, current.Created, time.GetUtcNow()), baseUrl, cancellationToken).ConfigureAwait(false);
    }

    public async Task DeleteUserAsync(string id, CancellationToken cancellationToken = default)
    {
        await FindUserAsync(id, cancellationToken).ConfigureAwait(false);
        await users.DeleteAsync(id, cancellationToken).ConfigureAwait(false);
    }

    public async Task<JsonObject> GetGroupAsync(string id, string baseUrl, CancellationToken cancellationToken = default)
        => ScimJson.ToJson(await FindGroupAsync(id, cancellationToken).ConfigureAwait(false), baseUrl);

    public async Task<JsonObject> ListGroupsAsync(string? filter, int? startIndex, int? count, string baseUrl, CancellationToken cancellationToken = default)
    {
        var (tree, start, take) = Query(filter, startIndex, count, ScimResourceKind.Group);
        var page = await groups.ListAsync(tree, start, take, cancellationToken).ConfigureAwait(false);
        return ListResponse(page.TotalResults, start, page.Resources.Select(g => ScimJson.ToJson(g, baseUrl)).ToList());
    }

    public async Task<JsonObject> CreateGroupAsync(JsonNode? body, string baseUrl, CancellationToken cancellationToken = default)
    {
        var now = time.GetUtcNow();
        var group = ScimJson.ToGroup(Object(body), Guid.CreateVersion7().ToString(), now, now);
        await EnsureUniqueDisplayNameAsync(group, cancellationToken).ConfigureAwait(false);
        await groups.CreateAsync(group, cancellationToken).ConfigureAwait(false);
        return ScimJson.ToJson(group, baseUrl);
    }

    public async Task<JsonObject> ReplaceGroupAsync(string id, JsonNode? body, string baseUrl, CancellationToken cancellationToken = default)
    {
        var current = await FindGroupAsync(id, cancellationToken).ConfigureAwait(false);
        return await SaveGroupAsync(ScimJson.ToGroup(Object(body), id, current.Created, time.GetUtcNow()), baseUrl, cancellationToken).ConfigureAwait(false);
    }

    public async Task<JsonObject> PatchGroupAsync(string id, JsonNode? body, string baseUrl, CancellationToken cancellationToken = default)
    {
        var current = await FindGroupAsync(id, cancellationToken).ConfigureAwait(false);
        var patched = ScimPatch.Apply(ScimJson.ToJson(current, null), body, ScimResourceKind.Group);
        return await SaveGroupAsync(ScimJson.ToGroup(patched, id, current.Created, time.GetUtcNow()), baseUrl, cancellationToken).ConfigureAwait(false);
    }

    public async Task DeleteGroupAsync(string id, CancellationToken cancellationToken = default)
    {
        await FindGroupAsync(id, cancellationToken).ConfigureAwait(false);
        await groups.DeleteAsync(id, cancellationToken).ConfigureAwait(false);
    }

    private async Task<JsonObject> SaveUserAsync(ScimUser user, string baseUrl, CancellationToken cancellationToken)
    {
        await EnsureUniqueUserNameAsync(user, cancellationToken).ConfigureAwait(false);
        await users.ReplaceAsync(user, cancellationToken).ConfigureAwait(false);
        return await UserJsonAsync(user, baseUrl, cancellationToken).ConfigureAwait(false);
    }

    private async Task<JsonObject> SaveGroupAsync(ScimGroup group, string baseUrl, CancellationToken cancellationToken)
    {
        await EnsureUniqueDisplayNameAsync(group, cancellationToken).ConfigureAwait(false);
        await groups.ReplaceAsync(group, cancellationToken).ConfigureAwait(false);
        return ScimJson.ToJson(group, baseUrl);
    }

    // groups is read-only on a user: it comes from the groups' members.
    private async Task<JsonObject> UserJsonAsync(ScimUser user, string baseUrl, CancellationToken cancellationToken)
    {
        var memberOf = await groups.ListAsync(new ScimValuePath("members", new ScimComparison("eq", "value", user.Id)), 1, MaxResults, cancellationToken).ConfigureAwait(false);
        return ScimJson.ToJson(user with { Groups = memberOf.Resources.Select(g => new ScimReference(g.Id, g.DisplayName)).ToList() }, baseUrl);
    }

    // A clear error for the common case. Two racing writes both pass this check; the store's unique index refuses the second.
    private async Task EnsureUniqueUserNameAsync(ScimUser user, CancellationToken cancellationToken)
    {
        var same = await users.ListAsync(new ScimComparison("eq", "userName", user.UserName), 1, 2, cancellationToken).ConfigureAwait(false);
        if (same.Resources.Any(u => u.Id != user.Id))
            throw new ScimException(409, ScimErrorTypes.Uniqueness, "userName is already taken.");
    }

    private async Task EnsureUniqueDisplayNameAsync(ScimGroup group, CancellationToken cancellationToken)
    {
        var same = await groups.ListAsync(new ScimComparison("eq", "displayName", group.DisplayName), 1, 2, cancellationToken).ConfigureAwait(false);
        if (same.Resources.Any(g => g.Id != group.Id))
            throw new ScimException(409, ScimErrorTypes.Uniqueness, "displayName is already taken.");
    }

    private async Task<ScimUser> FindUserAsync(string id, CancellationToken cancellationToken)
        => await users.FindAsync(id, cancellationToken).ConfigureAwait(false) ?? throw ScimException.NotFound($"User {id} not found.");

    private async Task<ScimGroup> FindGroupAsync(string id, CancellationToken cancellationToken)
        => await groups.FindAsync(id, cancellationToken).ConfigureAwait(false) ?? throw ScimException.NotFound($"Group {id} not found.");

    private static (ScimFilter? Filter, int Start, int Count) Query(string? filter, int? startIndex, int? count, ScimResourceKind kind)
    {
        ScimFilter? tree = null;
        if (filter is not null)
        {
            tree = ScimFilterParser.Parse(filter);
            ScimFilters.Check(tree, kind);
        }
        return (tree, Math.Max(startIndex ?? 1, 1), Math.Clamp(count ?? DefaultCount, 0, MaxResults));
    }

    private static JsonObject ListResponse(int total, int start, IReadOnlyList<JsonObject> resources) => new()
    {
        ["schemas"] = new JsonArray(ScimSchemas.ListResponse),
        ["totalResults"] = total,
        ["startIndex"] = start,
        ["itemsPerPage"] = resources.Count,
        ["Resources"] = new JsonArray(resources.ToArray<JsonNode>()),
    };

    private static JsonObject Object(JsonNode? body)
        => body as JsonObject ?? throw new ScimException(400, ScimErrorTypes.InvalidSyntax, "The body is a JSON object.");
}
