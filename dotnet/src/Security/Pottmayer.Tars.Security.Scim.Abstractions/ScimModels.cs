namespace Pottmayer.Tars.Security.Scim.Abstractions;

/// <summary>A SCIM user (RFC 7643, section 4.1) with the attributes spec/scim.md keeps.</summary>
public sealed record ScimUser
{
    /// <summary>Set by the service provider; never changes.</summary>
    public required string Id { get; init; }

    /// <summary>The directory's id, stored as sent.</summary>
    public string? ExternalId { get; init; }

    /// <summary>Unique case-insensitively.</summary>
    public required string UserName { get; init; }

    public ScimName? Name { get; init; }

    public string? DisplayName { get; init; }

    public IReadOnlyList<ScimEmail> Emails { get; init; } = [];

    /// <summary><c>false</c>: the user can't sign in, and their sessions and refresh tokens end.</summary>
    public bool Active { get; init; } = true;

    /// <summary>The enterprise extension, or null.</summary>
    public ScimEnterpriseUser? Enterprise { get; init; }

    /// <summary>Read-only: the groups whose members include the user. Filled when the user is answered, not stored.</summary>
    public IReadOnlyList<ScimReference> Groups { get; init; } = [];

    public DateTimeOffset Created { get; init; }

    public DateTimeOffset LastModified { get; init; }
}

public sealed record ScimName(string? GivenName, string? FamilyName, string? Formatted);

/// <summary>An e-mail address; at most one of a user's is primary.</summary>
public sealed record ScimEmail(string Value, string? Type = null, bool Primary = false);

/// <summary><c>urn:ietf:params:scim:schemas:extension:enterprise:2.0:User</c>, the part spec/scim.md keeps.</summary>
public sealed record ScimEnterpriseUser(string? EmployeeNumber, string? Department, string? ManagerId);

/// <summary>A reference to another resource: a group's member, a user's group.</summary>
public sealed record ScimReference(string Value, string? Display = null);

/// <summary>A SCIM group (RFC 7643, section 4.2); only users are members.</summary>
public sealed record ScimGroup
{
    public required string Id { get; init; }

    public string? ExternalId { get; init; }

    /// <summary>Unique case-insensitively.</summary>
    public required string DisplayName { get; init; }

    public IReadOnlyList<ScimReference> Members { get; init; } = [];

    public DateTimeOffset Created { get; init; }

    public DateTimeOffset LastModified { get; init; }
}

/// <summary>One page of a list: how many match in all, and this page's resources.</summary>
public sealed record ScimPage<T>(int TotalResults, IReadOnlyList<T> Resources);

/// <summary>The schema URNs.</summary>
public static class ScimSchemas
{
    public const string User = "urn:ietf:params:scim:schemas:core:2.0:User";
    public const string Group = "urn:ietf:params:scim:schemas:core:2.0:Group";
    public const string EnterpriseUser = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
    public const string ListResponse = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
    public const string PatchOp = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
    public const string Error = "urn:ietf:params:scim:api:messages:2.0:Error";
}
