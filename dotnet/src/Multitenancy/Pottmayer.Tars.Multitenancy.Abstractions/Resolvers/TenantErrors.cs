namespace Pottmayer.Tars.Multitenancy.Abstractions.Resolvers;

/// <summary>
/// Error codes of tenant resolution (spec/headers.md, Tenant).
/// </summary>
public static class TenantErrors
{
    /// <summary>The endpoint needs a tenant and the request names none (400).</summary>
    public const string Required = "Tars.TenantRequired";

    /// <summary>The request's sources name different tenants (403).</summary>
    public const string Mismatch = "Tars.TenantMismatch";
}
