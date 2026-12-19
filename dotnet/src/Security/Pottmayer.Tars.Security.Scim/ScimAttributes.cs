using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim;

/// <summary>Whether a resource is a user or a group.</summary>
public enum ScimResourceKind
{
    User,
    Group,
}

/// <summary>An attribute the service provider keeps (spec/scim.md), as RFC 7643 describes it.</summary>
internal sealed record ScimAttribute(
    string Name, string Type, bool MultiValued = false, bool Required = false, bool ReadOnly = false, bool CaseExact = false,
    IReadOnlyList<ScimAttribute>? Sub = null)
{
    public ScimAttribute? Find(string name) => Sub?.FirstOrDefault(a => a.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
}

/// <summary>The attributes of each resource, and how an attribute path resolves to one.</summary>
internal static class ScimAttributes
{
    private static readonly ScimAttribute Meta = new("meta", "complex", ReadOnly: true, CaseExact: true, Sub:
    [
        new("resourceType", "string", ReadOnly: true, CaseExact: true),
        new("created", "dateTime", ReadOnly: true),
        new("lastModified", "dateTime", ReadOnly: true),
        new("location", "reference", ReadOnly: true, CaseExact: true),
    ]);

    private static readonly ScimAttribute Id = new("id", "string", ReadOnly: true, CaseExact: true);
    private static readonly ScimAttribute ExternalId = new("externalId", "string", CaseExact: true);

    public static readonly IReadOnlyList<ScimAttribute> User =
    [
        Id, ExternalId,
        new("userName", "string", Required: true),
        new("name", "complex", Sub: [new("givenName", "string"), new("familyName", "string"), new("formatted", "string")]),
        new("displayName", "string"),
        new("emails", "complex", MultiValued: true, Sub: [new("value", "string"), new("type", "string"), new("primary", "boolean")]),
        new("active", "boolean"),
        new("groups", "complex", MultiValued: true, ReadOnly: true, Sub: [new("value", "string", ReadOnly: true, CaseExact: true), new("display", "string", ReadOnly: true)]),
        Meta,
    ];

    public static readonly IReadOnlyList<ScimAttribute> EnterpriseUser =
    [
        new("employeeNumber", "string"),
        new("department", "string"),
        new("manager", "complex", Sub: [new("value", "string", CaseExact: true)]),
    ];

    public static readonly IReadOnlyList<ScimAttribute> Group =
    [
        Id, ExternalId,
        new("displayName", "string", Required: true),
        new("members", "complex", MultiValued: true, Sub: [new("value", "string", CaseExact: true), new("display", "string")]),
        Meta,
    ];

    public static string CoreSchema(ScimResourceKind kind) => kind == ScimResourceKind.User ? ScimSchemas.User : ScimSchemas.Group;

    /// <summary>
    /// <paramref name="path"/> without its value filter, split into a schema (a URN prefix, or null), an attribute and a
    /// sub-attribute: <c>urn:…:User:name.familyName</c> → (<c>urn:…:User</c>, <c>name</c>, <c>familyName</c>).
    /// </summary>
    public static (string? Schema, string Attribute, string? Sub) Split(string path)
    {
        string? schema = null;
        var rest = path;
        if (path.StartsWith("urn:", StringComparison.OrdinalIgnoreCase))
        {
            var colon = path.LastIndexOf(':');
            schema = path[..colon];
            rest = path[(colon + 1)..];
        }
        var dot = rest.IndexOf('.');
        return dot < 0 ? (schema, rest, null) : (schema, rest[..dot], rest[(dot + 1)..]);
    }

    /// <summary>The attributes under <paramref name="schema"/> (null: the core schema), or null for a schema the resource doesn't have.</summary>
    public static IReadOnlyList<ScimAttribute>? Under(ScimResourceKind kind, string? schema)
    {
        if (schema is null || schema.Equals(CoreSchema(kind), StringComparison.OrdinalIgnoreCase))
            return kind == ScimResourceKind.User ? User : Group;
        return kind == ScimResourceKind.User && schema.Equals(ScimSchemas.EnterpriseUser, StringComparison.OrdinalIgnoreCase) ? EnterpriseUser : null;
    }

    public static ScimAttribute? Find(IReadOnlyList<ScimAttribute> attributes, string name)
        => attributes.FirstOrDefault(a => a.Name.Equals(name, StringComparison.OrdinalIgnoreCase));

    public static bool IsExtension(string? schema) => schema is not null && schema.Equals(ScimSchemas.EnterpriseUser, StringComparison.OrdinalIgnoreCase);
}
