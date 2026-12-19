using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;

namespace Pottmayer.Tars.Security.Identity.Provider.Options;

/// <summary>Validates <see cref="IdentityProviderOptions"/> at startup.</summary>
internal static class IdentityProviderOptionsValidation
{
    public static bool Validate(IdentityProviderOptions o)
    {
        var l = o.Lifetimes;
        return IsKey(o.EncryptionKey) && IsAbsolute(o.LoginUrl) && IsAbsolute(o.ConsentUrl)
            && (!o.Features.DeviceAuthorization || IsAbsolute(o.DeviceUrl))
            && (o.ErrorUrl is null || IsAbsolute(o.ErrorUrl))
            && new[] { l.AuthorizationCode, l.PushedAuthorizationRequest, l.IdToken, l.RefreshToken, l.RefreshTokenIdle, l.DeviceCode, l.Interaction, l.DpopProof }.All(t => t > TimeSpan.Zero)
            && o.Clients.All(ValidClient)
            && o.Clients.Select(c => c.ClientId).Distinct(StringComparer.Ordinal).Count() == o.Clients.Count
            && o.Scopes.All(s => !string.IsNullOrWhiteSpace(s.Name) && !s.Name.Contains(' '))
            && o.Scopes.Select(s => s.Name).Concat(StandardScopes.All).Distinct(StringComparer.Ordinal).Count() == o.Scopes.Count + StandardScopes.All.Count
            && o.Resources.All(r => Uri.TryCreate(r.Uri, UriKind.Absolute, out var u) && u.Fragment.Length == 0)
            && o.Resources.Select(r => r.Uri).Distinct(StringComparer.Ordinal).Count() == o.Resources.Count
            && (o.Registration.Mode != RegistrationMode.InitialAccessToken || o.Registration.InitialAccessTokens.Count > 0);
    }

    private static bool ValidClient(ConfiguredClientOptions c)
        => !string.IsNullOrWhiteSpace(c.ClientId)
           && ClientAuthMethods.All.Contains(c.TokenEndpointAuthMethod)
           && (!ClientAuthMethods.UsesSecret(c.TokenEndpointAuthMethod) || !string.IsNullOrEmpty(c.ClientSecret))
           && c.RedirectUris.All(RedirectUris.IsRegistrable);

    private static bool IsKey(string key)
    {
        var bytes = new byte[64];
        return Convert.TryFromBase64String(key, bytes, out var n) && n == 32;
    }

    private static bool IsAbsolute(string? url) => Uri.TryCreate(url, UriKind.Absolute, out _);
}
