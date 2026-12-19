namespace Pottmayer.Tars.Security.Scim.Abstractions;

/// <summary>A SCIM error (RFC 7644, section 3.12): answered as the SCIM error body, not Problem Details.</summary>
public sealed class ScimException(int status, string? scimType, string detail) : Exception(detail)
{
    public int Status { get; } = status;

    /// <summary><see cref="ScimErrorTypes"/>, or null (a 404 has none).</summary>
    public string? ScimType { get; } = scimType;

    public static ScimException NotFound(string detail) => new(404, null, detail);
}

/// <summary>The <c>scimType</c> values spec/scim.md uses.</summary>
public static class ScimErrorTypes
{
    public const string InvalidFilter = "invalidFilter";
    public const string InvalidPath = "invalidPath";
    public const string InvalidSyntax = "invalidSyntax";
    public const string InvalidValue = "invalidValue";
    public const string Mutability = "mutability";
    public const string NoTarget = "noTarget";
    public const string Uniqueness = "uniqueness";
}
