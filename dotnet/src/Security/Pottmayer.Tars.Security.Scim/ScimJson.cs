using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim;

/// <summary>
/// Resources to and from their SCIM JSON. Reading keeps only the attributes spec/scim.md lists (directories send many
/// more) and never <c>id</c>, <c>groups</c> or <c>meta</c>; attribute names are case-insensitive.
/// </summary>
public static class ScimJson
{
    /// <summary>The user's JSON; <c>meta.location</c> under <paramref name="baseUrl"/> when given.</summary>
    public static JsonObject ToJson(ScimUser user, string? baseUrl)
    {
        var json = new JsonObject { ["schemas"] = Schemas(ScimSchemas.User, user.Enterprise is null ? null : ScimSchemas.EnterpriseUser), ["id"] = user.Id };
        Set(json, "externalId", user.ExternalId);
        json["userName"] = user.UserName;
        if (user.Name is { } name && Object(("givenName", name.GivenName), ("familyName", name.FamilyName), ("formatted", name.Formatted)) is { } n)
            json["name"] = n;
        Set(json, "displayName", user.DisplayName);
        if (user.Emails.Count > 0)
            json["emails"] = new JsonArray(user.Emails.Select(e =>
            {
                var email = new JsonObject { ["value"] = e.Value };
                Set(email, "type", e.Type);
                if (e.Primary) email["primary"] = true;
                return (JsonNode)email;
            }).ToArray());
        json["active"] = user.Active;
        if (user.Groups.Count > 0)
            json["groups"] = References(user.Groups);
        if (user.Enterprise is { } enterprise)
        {
            var extension = Object(("employeeNumber", enterprise.EmployeeNumber), ("department", enterprise.Department)) ?? [];
            if (enterprise.ManagerId is not null)
                extension["manager"] = new JsonObject { ["value"] = enterprise.ManagerId };
            json[ScimSchemas.EnterpriseUser] = extension;
        }
        json["meta"] = Meta("User", user.Created, user.LastModified, baseUrl is null ? null : $"{baseUrl}/Users/{user.Id}");
        return json;
    }

    /// <summary>The group's JSON; <c>meta.location</c> under <paramref name="baseUrl"/> when given.</summary>
    public static JsonObject ToJson(ScimGroup group, string? baseUrl)
    {
        var json = new JsonObject { ["schemas"] = Schemas(ScimSchemas.Group, null), ["id"] = group.Id };
        Set(json, "externalId", group.ExternalId);
        json["displayName"] = group.DisplayName;
        if (group.Members.Count > 0)
            json["members"] = References(group.Members);
        json["meta"] = Meta("Group", group.Created, group.LastModified, baseUrl is null ? null : $"{baseUrl}/Groups/{group.Id}");
        return json;
    }

    /// <summary>A user from a request's JSON, with <paramref name="id"/> and the given times.</summary>
    /// <exception cref="ScimException">400 <c>invalidValue</c>: no <c>userName</c>, a wrongly typed value, or two primary e-mails.</exception>
    public static ScimUser ToUser(JsonObject json, string id, DateTimeOffset created, DateTimeOffset lastModified)
    {
        var name = ScimFilters.Get(json, "name") as JsonObject;
        var emails = Items(json, "emails").Select(e => new ScimEmail(Text(e, "value") ?? throw Invalid("Every e-mail needs a value."), Text(e, "type"), Flag(e, "primary") ?? false)).ToList();
        if (emails.Count(e => e.Primary) > 1)
            throw Invalid("At most one e-mail is primary.");
        var extension = ScimFilters.Get(json, ScimSchemas.EnterpriseUser) as JsonObject;
        return new ScimUser
        {
            Id = id,
            ExternalId = Text(json, "externalId"),
            UserName = Required(json, "userName"),
            Name = name is null ? null : new ScimName(Text(name, "givenName"), Text(name, "familyName"), Text(name, "formatted")),
            DisplayName = Text(json, "displayName"),
            Emails = emails,
            Active = Flag(json, "active") ?? true,
            Enterprise = extension is null ? null
                : new ScimEnterpriseUser(Text(extension, "employeeNumber"), Text(extension, "department"), Text(ScimFilters.Get(extension, "manager") as JsonObject, "value")),
            Created = created,
            LastModified = lastModified,
        };
    }

    /// <summary>A group from a request's JSON, with <paramref name="id"/> and the given times.</summary>
    /// <exception cref="ScimException">400 <c>invalidValue</c>: no <c>displayName</c>, or a member without a value.</exception>
    public static ScimGroup ToGroup(JsonObject json, string id, DateTimeOffset created, DateTimeOffset lastModified) => new()
    {
        Id = id,
        ExternalId = Text(json, "externalId"),
        DisplayName = Required(json, "displayName"),
        Members = Items(json, "members").Select(m => new ScimReference(Text(m, "value") ?? throw Invalid("Every member needs a value."), Text(m, "display"))).ToList(),
        Created = created,
        LastModified = lastModified,
    };

    private static JsonArray Schemas(string core, string? extension)
        => extension is null ? new JsonArray(core) : new JsonArray(core, extension);

    private static JsonArray References(IEnumerable<ScimReference> references)
        => new(references.Select(r =>
        {
            var reference = new JsonObject { ["value"] = r.Value };
            Set(reference, "display", r.Display);
            return (JsonNode)reference;
        }).ToArray());

    private static JsonObject Meta(string resourceType, DateTimeOffset created, DateTimeOffset lastModified, string? location)
    {
        var meta = new JsonObject
        {
            ["resourceType"] = resourceType,
            ["created"] = created.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture),
            ["lastModified"] = lastModified.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture),
        };
        Set(meta, "location", location);
        return meta;
    }

    private static JsonObject? Object(params (string Name, string? Value)[] values)
    {
        if (values.All(v => v.Value is null))
            return null;
        var json = new JsonObject();
        foreach (var (name, value) in values)
            Set(json, name, value);
        return json;
    }

    private static void Set(JsonObject json, string name, string? value)
    {
        if (value is not null)
            json[name] = value;
    }

    private static IEnumerable<JsonObject> Items(JsonObject json, string name) => ScimFilters.Get(json, name) switch
    {
        null => [],
        JsonArray items => items.Select(i => i as JsonObject ?? throw Invalid($"Every {name} value is an object.")),
        _ => throw Invalid($"{name} is a list."),
    };

    private static string Required(JsonObject json, string name)
        => Text(json, name) is { Length: > 0 } value ? value : throw Invalid($"{name} is required.");

    private static string? Text(JsonObject? json, string name) => ScimFilters.Get(json, name) switch
    {
        null => null,
        JsonValue v when v.GetValueKind() == JsonValueKind.String => v.GetValue<string>(),
        _ => throw Invalid($"{name} is a string."),
    };

    private static bool? Flag(JsonObject json, string name) => ScimFilters.Get(json, name) switch
    {
        null => null,
        JsonValue v when v.GetValueKind() is JsonValueKind.True or JsonValueKind.False => v.GetValue<bool>(),
        // Entra sends "True" and "False" as strings for active.
        JsonValue v when v.GetValueKind() == JsonValueKind.String && bool.TryParse(v.GetValue<string>(), out var parsed) => parsed,
        _ => throw Invalid($"{name} is a boolean."),
    };

    private static ScimException Invalid(string detail) => new(400, ScimErrorTypes.InvalidValue, detail);
}
