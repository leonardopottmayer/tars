namespace Pottmayer.Tars.Security.Identity.Provider.Protocol;

/// <summary>The OpenID Connect scopes and the claims each releases (spec/identity-provider.md, "Scopes and claims").</summary>
public static class StandardScopes
{
    public const string OpenId = "openid";
    public const string Profile = "profile";
    public const string Email = "email";
    public const string OfflineAccess = "offline_access";

    public static readonly IReadOnlyList<string> All = [OpenId, Profile, Email, OfflineAccess];

    /// <summary>The claims released by each scope.</summary>
    public static readonly IReadOnlyDictionary<string, IReadOnlyList<string>> Claims = new Dictionary<string, IReadOnlyList<string>>
    {
        [OpenId] = ["sub"],
        [Profile] = ["name", "given_name", "family_name", "preferred_username", "picture", "locale", "zoneinfo", "updated_at"],
        [Email] = ["email", "email_verified"],
    };

    /// <summary>The user's claims the granted scopes release; a claim the user doesn't have is left out.</summary>
    public static IReadOnlyDictionary<string, object> Release(IEnumerable<string> scopes, IReadOnlyDictionary<string, object?> userClaims)
    {
        var released = new Dictionary<string, object>(StringComparer.Ordinal);
        foreach (var scope in scopes)
            if (Claims.TryGetValue(scope, out var names))
                foreach (var name in names)
                    if (userClaims.TryGetValue(name, out var value) && value is not null)
                        released[name] = value;
        return released;
    }

    public static readonly IReadOnlyDictionary<string, string> Descriptions = new Dictionary<string, string>
    {
        [OpenId] = "Sign you in",
        [Profile] = "Read your name and profile picture",
        [Email] = "Read your e-mail address",
        [OfflineAccess] = "Stay signed in when you are away",
    };
}
