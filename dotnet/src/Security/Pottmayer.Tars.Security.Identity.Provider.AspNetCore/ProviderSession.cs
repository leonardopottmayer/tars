using System.Globalization;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Pottmayer.Tars.Security.Identity.Provider.Interactions;

namespace Pottmayer.Tars.Security.Identity.Provider.AspNetCore;

/// <summary>Who the provider's own session says the browser's user is, and when and how they signed in.</summary>
public sealed record ProviderSessionUser(string Subject, DateTimeOffset AuthTime, IReadOnlyList<string> Amr);

/// <summary>
/// The provider's browser state: its session cookie (single sign-on across clients, <c>prompt=none</c>) and the browser
/// key that binds interactions to the browser (spec/identity-provider.md, "Interactions").
/// </summary>
public static class ProviderSession
{
    /// <summary>The cookie authentication scheme of the provider's session.</summary>
    public const string Scheme = "Tars.IdentityProvider";

    /// <summary>The cookie holding the browser key.</summary>
    public const string BrowserKeyCookie = "tars.idp.browser";

    /// <summary>The browser's key, created and set as a cookie when it has none.</summary>
    public static string GetOrCreateBrowserKey(HttpContext context)
    {
        if (context.Request.Cookies.TryGetValue(BrowserKeyCookie, out var key) && key.Length == 64)
            return key;
        key = InteractionService.NewBrowserKey();
        context.Response.Cookies.Append(BrowserKeyCookie, key, new CookieOptions
        {
            HttpOnly = true,
            Secure = context.Request.IsHttps,
            SameSite = SameSiteMode.Lax,
            IsEssential = true,
            Path = "/",
        });
        return key;
    }

    /// <summary>The browser's key, or <c>null</c> when it has none.</summary>
    public static string? BrowserKey(HttpContext context)
        => context.Request.Cookies.TryGetValue(BrowserKeyCookie, out var key) ? key : null;

    /// <summary>Starts (or replaces) the provider's session for the user.</summary>
    public static Task SignInAsync(HttpContext context, ProviderSessionUser user)
    {
        var identity = new ClaimsIdentity(
            [
                new Claim("sub", user.Subject),
                new Claim("auth_time", user.AuthTime.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)),
                .. user.Amr.Select(a => new Claim("amr", a)),
            ], Scheme, "sub", null);
        return context.SignInAsync(Scheme, new ClaimsPrincipal(identity));
    }

    /// <summary>The session's user, or <c>null</c> without a session.</summary>
    public static async Task<ProviderSessionUser?> ReadAsync(HttpContext context)
    {
        var result = await context.AuthenticateAsync(Scheme);
        return result.Succeeded ? FromPrincipal(result.Principal) : null;
    }

    /// <summary>Ends the provider's session.</summary>
    public static Task SignOutAsync(HttpContext context) => context.SignOutAsync(Scheme);

    /// <summary>
    /// The user an application access token describes: <c>sub</c> (or the mapped name identifier), <c>auth_time</c>
    /// (or <c>iat</c>) and <c>amr</c>.
    /// </summary>
    public static ProviderSessionUser? FromPrincipal(ClaimsPrincipal? principal)
    {
        var subject = principal?.FindFirst("sub")?.Value ?? principal?.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        if (principal is null || string.IsNullOrEmpty(subject))
            return null;
        var seconds = principal.FindFirst("auth_time")?.Value ?? principal.FindFirst("iat")?.Value;
        var authTime = long.TryParse(seconds, NumberStyles.Integer, CultureInfo.InvariantCulture, out var s)
            ? DateTimeOffset.FromUnixTimeSeconds(s)
            : DateTimeOffset.UtcNow;
        var amr = principal.FindAll("amr").Concat(principal.FindAll(ClaimTypes.AuthenticationMethod)).Select(c => c.Value).Distinct().ToList();
        return new ProviderSessionUser(subject, authTime, amr);
    }
}
