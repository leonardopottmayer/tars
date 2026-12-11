namespace Pottmayer.Tars.Security.Authorization.Abstractions;

/// <summary>
/// Claims a request authenticated with an API key carries, besides its owner's subject id. The API key
/// validator adds them; the permission bound (<c>AddTarsApiKeyPermissionBound</c>) reads them.
/// </summary>
public static class ApiKeyClaims
{
    /// <summary>The key's id. Its presence tells a key from a session.</summary>
    public const string KeyId = "api_key_id";

    /// <summary><see cref="FullAccess"/> or <see cref="ListedAccess"/>.</summary>
    public const string Access = "api_key_access";

    /// <summary>One claim per permission of a <see cref="ListedAccess"/> key.</summary>
    public const string Permission = "api_key_permission";

    /// <summary>The key does whatever its owner does.</summary>
    public const string FullAccess = "full";

    /// <summary>The key does only what its owner does <b>and</b> it lists.</summary>
    public const string ListedAccess = "listed";
}
