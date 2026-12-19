using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Primitives;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using OpenIddict.Server;
using OpenIddict.Abstractions;
using OpenIddict.Server.AspNetCore;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.AspNetCore;
using Pottmayer.Tars.Security.Identity.Provider.Interactions;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Endpoints;

/// <summary>
/// The protocol endpoints OpenIddict hands back to the application (passthrough): authorization, token, UserInfo and
/// device verification. OpenIddict has validated the request by then; these decide who the user is and what is granted.
/// </summary>
public static class OpenIddictProviderEndpoints
{
    private const string Scheme = OpenIddictServerAspNetCoreDefaults.AuthenticationScheme;

    /// <summary>The transaction property holding the actor token's principal of a token exchange.</summary>
    internal const string ActorPrincipalProperty = "tars:actor_principal";

    /// <summary>Maps <c>/connect/authorize</c>, <c>/connect/token</c>, <c>/connect/userinfo</c> and <c>/connect/verify</c>.</summary>
    public static IEndpointRouteBuilder MapTarsIdentityProviderProtocolEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapMethods(OpenIddictProviderPaths.Authorization, ["GET", "POST"], AuthorizeAsync).AllowAnonymous().ExcludeFromDescription();
        app.MapPost(OpenIddictProviderPaths.Token, TokenAsync).AllowAnonymous().ExcludeFromDescription();
        app.MapMethods(OpenIddictProviderPaths.UserInfo, ["GET", "POST"], UserInfoAsync).AllowAnonymous().ExcludeFromDescription();
        app.MapGet(OpenIddictProviderPaths.Verification, VerifyAsync).AllowAnonymous().ExcludeFromDescription();
        return app;
    }

    private static async Task<IResult> AuthorizeAsync(HttpContext http, InteractionService interactions, IClientDirectory clients, IOptions<IdentityProviderOptions> options, TimeProvider time)
    {
        var request = http.GetOpenIddictServerRequest()!;
        var client = (await clients.FindAsync(request.ClientId!, http.RequestAborted))!;
        var browserKey = ProviderSession.GetOrCreateBrowserKey(http);

        if (request.GetParameter(InteractionService.Parameter)?.ToString() is { } id)
        {
            var done = await interactions.TakeCompletedAsync(id, browserKey, http.RequestAborted);
            if (done is null)
                return Error(Errors.InvalidRequest, "The interaction is unknown, expired or already used.");
            if (done.Aborted)
                return Error(Errors.AccessDenied, "The user refused.");
            return Results.SignIn(Principal(done.Subject!, done.AuthTime, done.Amr, done.GrantedScopes!, done.Resources, client, options.Value), authenticationScheme: Scheme);
        }

        var scopes = AllowedScopes(request.GetScopes(), client, options.Value);
        var resources = request.GetResources().ToList();
        var session = await ProviderSession.ReadAsync(http);
        var needsLogin = session is null || request.HasPromptValue(PromptValues.Login)
            || (request.MaxAge is { } maxAge && time.GetUtcNow() - session.AuthTime > TimeSpan.FromSeconds(maxAge));
        var forceConsent = request.HasPromptValue(PromptValues.Consent);

        if (!needsLogin && !await interactions.NeedsConsentAsync(session!.Subject, client, scopes, forceConsent, http.RequestAborted))
            return Results.SignIn(Principal(session.Subject, session.AuthTime, session.Amr, scopes, resources, client, options.Value), authenticationScheme: Scheme);

        if (request.HasPromptValue(PromptValues.None))
            return Error(needsLogin ? Errors.LoginRequired : Errors.ConsentRequired, "The user must interact.");

        var started = await interactions.StartAsync(browserKey, client, scopes, resources, ResumeUrl(http, request), forceConsent,
            needsLogin ? null : session!.Subject, session?.AuthTime, session?.Amr, cancellationToken: http.RequestAborted);
        return Results.Redirect(started.RedirectTo);
    }

    private static async Task<IResult> TokenAsync(HttpContext http, IClientDirectory clients, IProviderUserService users, IOptions<IdentityProviderOptions> options)
    {
        var request = http.GetOpenIddictServerRequest()!;

        if (request.IsClientCredentialsGrantType())
        {
            var client = (await clients.FindAsync(request.ClientId!, http.RequestAborted))!;
            return Results.SignIn(Principal(client.ClientId, null, [], AllowedScopes(request.GetScopes(), client, options.Value),
                request.GetResources().ToList(), client, options.Value), authenticationScheme: Scheme);
        }

        var result = await http.AuthenticateAsync(Scheme);
        var principal = result.Principal;
        var subject = principal?.GetClaim(Claims.Subject);
        if (principal is null || subject is null)
            return Error(Errors.InvalidGrant, "The grant is no longer valid.");

        if (request.IsTokenExchangeGrantType())
            return Results.SignIn(Exchange(http, request, principal, options.Value), authenticationScheme: Scheme);

        // Code, refresh token and device code: the grant stands only while the user may still sign in.
        if (await users.FindAsync(subject, http.RequestAborted) is not { IsActive: true })
            return Error(Errors.InvalidGrant, "The user can no longer sign in.");
        return Results.SignIn(principal, authenticationScheme: Scheme);
    }

    private static async Task<IResult> UserInfoAsync(HttpContext http, IProviderUserService users)
    {
        var principal = (await http.AuthenticateAsync(Scheme)).Principal;
        var subject = principal?.GetClaim(Claims.Subject);
        if (principal is null || subject is null || await users.FindAsync(subject, http.RequestAborted) is not { IsActive: true } user)
            return Results.Challenge(authenticationSchemes: [Scheme]);

        var claims = new Dictionary<string, object>(StandardScopes.Release(principal.GetScopes(), user.Claims)) { [Claims.Subject] = subject };
        return Results.Json(claims);
    }

    private static async Task<IResult> VerifyAsync(HttpContext http, InteractionService interactions, IClientDirectory clients, IOptions<IdentityProviderOptions> options)
    {
        var request = http.GetOpenIddictServerRequest()!;
        var deviceUrl = options.Value.DeviceUrl;
        if (string.IsNullOrEmpty(request.UserCode))
            return Results.Redirect(deviceUrl);

        var code = (await http.AuthenticateAsync(Scheme)).Principal;
        if (code?.GetClaim(Claims.ClientId) is not { } clientId || await clients.FindAsync(clientId, http.RequestAborted) is not { } client)
            return Results.Redirect(QueryHelpers.AddQueryString(deviceUrl, "error", "invalid_user_code"));

        var browserKey = ProviderSession.GetOrCreateBrowserKey(http);
        if (request.GetParameter(InteractionService.Parameter)?.ToString() is { } id)
        {
            var done = await interactions.TakeCompletedAsync(id, browserKey, http.RequestAborted);
            if (done is null || done.Aborted)
                return Results.Forbid(Denied(QueryHelpers.AddQueryString(deviceUrl, "error", "access_denied")), [Scheme]);
            var principal = Principal(done.Subject!, done.AuthTime, done.Amr, done.GrantedScopes!, done.Resources, client, options.Value);
            return Results.SignIn(principal, new AuthenticationProperties { RedirectUri = QueryHelpers.AddQueryString(deviceUrl, "result", "approved") }, Scheme);
        }

        var scopes = AllowedScopes(code.GetScopes(), client, options.Value);
        var session = await ProviderSession.ReadAsync(http);
        var started = await interactions.StartAsync(browserKey, client, scopes, code.GetResources().ToList(), http.Request.GetDisplayUrl(), forceConsent: true,
            session?.Subject, session?.AuthTime, session?.Amr, request.UserCode, http.RequestAborted);
        return Results.Redirect(started.RedirectTo);
    }

    /// <summary>The access token principal of a token exchange: the subject's <c>sub</c>, and <c>act</c> for who acts.</summary>
    private static ClaimsPrincipal Exchange(HttpContext http, OpenIddictRequest request, ClaimsPrincipal subjectToken, IdentityProviderOptions options)
    {
        var subjectScopes = subjectToken.GetScopes();
        var requested = request.GetScopes();
        var scopes = requested.IsDefaultOrEmpty ? subjectScopes : [.. requested.Intersect(subjectScopes)];
        var resources = request.GetResources().Concat(request.GetAudiences()).Distinct().ToList();

        var act = new Dictionary<string, object?> { ["client_id"] = request.ClientId };
        var actor = http.Features.Get<OpenIddictServerAspNetCoreFeature>()?.Transaction?.GetProperty<ClaimsPrincipal>(ActorPrincipalProperty);
        if (actor?.GetClaim(Claims.Subject) is { } actorSubject)
            act["sub"] = actorSubject;
        if (subjectToken.GetClaim("act") is { } previous)
            act["act"] = JsonSerializer.Deserialize<JsonElement>(previous);

        var identity = new ClaimsIdentity(TokenValidationParameters.DefaultAuthenticationType, Claims.Name, Claims.Role);
        identity.AddClaims(subjectToken.Claims.Where(c => c.Type is Claims.Subject or Claims.AuthenticationTime or "amr")
            .Select(c => new Claim(c.Type, c.Value, c.ValueType)));
        identity.AddClaim(new Claim("act", JsonSerializer.Serialize(act), JsonClaimValueTypes.Json));
        identity.SetScopes(scopes).SetResources(resources).SetAudiences(resources.Count > 0 ? [.. resources] : [options.DefaultAudience]);
        identity.SetDestinations(_ => [Destinations.AccessToken]);
        return new ClaimsPrincipal(identity);
    }

    /// <summary>The principal OpenIddict turns into the code, tokens and ID token.</summary>
    internal static ClaimsPrincipal Principal(string subject, DateTimeOffset? authTime, IReadOnlyList<string> amr, IReadOnlyCollection<string> scopes,
        IReadOnlyCollection<string> resources, ProviderClient client, IdentityProviderOptions options)
    {
        var identity = new ClaimsIdentity(TokenValidationParameters.DefaultAuthenticationType, Claims.Name, Claims.Role);
        identity.SetClaim(Claims.Subject, subject);
        if (authTime is { } at)
            identity.AddClaim(new Claim(Claims.AuthenticationTime, at.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture), ClaimValueTypes.Integer64));
        if (amr.Count > 0)
            identity.SetClaims("amr", [.. amr]);

        // A refresh token (offline_access) needs a client allowed the grant; an OpenID Connect request must also ask for it.
        var refresh = client.GrantTypes.Contains(Abstractions.GrantTypes.RefreshToken) && subject != client.ClientId;
        var granted = scopes.Where(s => s != StandardScopes.OfflineAccess || refresh).ToList();
        if (refresh && !granted.Contains(StandardScopes.OpenId) && !granted.Contains(StandardScopes.OfflineAccess))
            granted.Add(StandardScopes.OfflineAccess);

        identity.SetScopes(granted).SetResources(resources).SetAudiences(resources.Count > 0 ? [.. resources] : [options.DefaultAudience]);
        identity.SetDestinations(c => c.Type is Claims.Subject or Claims.AuthenticationTime or "amr"
            ? [Destinations.AccessToken, Destinations.IdentityToken]
            : [Destinations.AccessToken]);
        return new ClaimsPrincipal(identity);
    }

    /// <summary>
    /// The requested scopes the client may use: the standard ones and the catalog's, limited to the client's own list
    /// when it has one. Anything else is dropped, not an error.
    /// </summary>
    internal static List<string> AllowedScopes(IEnumerable<string> requested, ProviderClient client, IdentityProviderOptions options)
        => [.. requested.Distinct().Where(s =>
            (StandardScopes.All.Contains(s) || options.Scopes.Any(c => c.Name == s))
            && (client.Scopes.Count == 0 || StandardScopes.All.Contains(s) || client.Scopes.Contains(s)))];

    /// <summary>The URL the browser comes back to when the interaction completes: the same request.</summary>
    private static string ResumeUrl(HttpContext http, OpenIddictRequest request)
    {
        var query = request.GetParameters()
            .Where(p => p.Key != InteractionService.Parameter && p.Key != Parameters.Prompt)
            .SelectMany(p => ((StringValues)p.Value).Select(v => KeyValuePair.Create(p.Key, v)));
        return $"{http.Request.Scheme}://{http.Request.Host}{http.Request.PathBase}{OpenIddictProviderPaths.Authorization}{QueryString.Create(query)}";
    }

    private static AuthenticationProperties Denied(string redirectUri) => new() { RedirectUri = redirectUri };

    private static IResult Error(string error, string description)
        => Results.Forbid(new AuthenticationProperties(new Dictionary<string, string?>
        {
            [OpenIddictServerAspNetCoreConstants.Properties.Error] = error,
            [OpenIddictServerAspNetCoreConstants.Properties.ErrorDescription] = description,
        }), [Scheme]);
}

/// <summary>The protocol paths of spec/identity-provider.md.</summary>
public static class OpenIddictProviderPaths
{
    public const string Authorization = "/connect/authorize";
    public const string PushedAuthorization = "/connect/par";
    public const string Token = "/connect/token";
    public const string Introspection = "/connect/introspect";
    public const string Revocation = "/connect/revoke";
    public const string UserInfo = "/connect/userinfo";
    public const string DeviceAuthorization = "/connect/device";
    public const string Verification = "/connect/verify";
    public const string JsonWebKeySet = "/.well-known/jwks.json";
    public const string OpenIdConfiguration = "/.well-known/openid-configuration";
    public const string AuthorizationServerMetadata = "/.well-known/oauth-authorization-server";
}
