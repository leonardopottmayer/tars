namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>
/// Who receives a message: a connection matches when it matches every field that is set. <see cref="All"/> (no field)
/// reaches every connection.
/// </summary>
public sealed record RealtimeTarget(string? Tenant = null, string? User = null, string? Group = null, string? Connection = null)
{
    public static readonly RealtimeTarget All = new();

    public static RealtimeTarget ForTenant(string tenant) => new(Tenant: tenant);
    public static RealtimeTarget ForUser(string user, string? tenant = null) => new(Tenant: tenant, User: user);
    public static RealtimeTarget ForGroup(string group, string? tenant = null) => new(Tenant: tenant, Group: group);
    public static RealtimeTarget ForConnection(string connection) => new(Connection: connection);

    public bool Matches(IRealtimeConnection connection)
        => (Tenant is null || Tenant == connection.Tenant)
           && (User is null || User == connection.User)
           && (Group is null || connection.IsInGroup(Group))
           && (Connection is null || Connection == connection.Id);
}
