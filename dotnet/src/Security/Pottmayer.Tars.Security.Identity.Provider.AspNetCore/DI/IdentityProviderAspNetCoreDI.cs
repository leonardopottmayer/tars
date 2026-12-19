using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace Pottmayer.Tars.Security.Identity.Provider.AspNetCore.DI;

public static class IdentityProviderAspNetCoreDI
{
    /// <summary>
    /// Adds the cookie scheme of the provider's own session (<see cref="ProviderSession.Scheme"/>): the browser stays
    /// signed in to the provider, so a second client doesn't ask for a login again and <c>prompt=none</c> works.
    /// </summary>
    public static AuthenticationBuilder AddTarsIdentityProviderSession(this AuthenticationBuilder builder, Action<Microsoft.AspNetCore.Authentication.Cookies.CookieAuthenticationOptions>? configure = null)
        => builder.AddCookie(ProviderSession.Scheme, o =>
        {
            o.Cookie.Name = "tars.idp.session";
            o.Cookie.HttpOnly = true;
            o.Cookie.SameSite = SameSiteMode.Lax;
            o.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            o.ExpireTimeSpan = TimeSpan.FromDays(14);
            o.SlidingExpiration = true;
            // The provider redirects itself; a cookie challenge must never send the browser anywhere.
            o.Events.OnRedirectToLogin = ctx => { ctx.Response.StatusCode = StatusCodes.Status401Unauthorized; return Task.CompletedTask; };
            o.Events.OnRedirectToAccessDenied = ctx => { ctx.Response.StatusCode = StatusCodes.Status403Forbidden; return Task.CompletedTask; };
            configure?.Invoke(o);
        });
}
