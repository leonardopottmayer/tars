using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Clients;
using Pottmayer.Tars.Security.Identity.Provider.Interactions;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Extensions;

namespace Pottmayer.Tars.Security.Identity.Provider.AspNetCore.Endpoints;

/// <summary>The engine-neutral HTTP endpoints of spec/identity-provider.md: interactions and dynamic client registration.</summary>
public static class IdentityProviderEndpoints
{
    /// <summary>The interactions' base path.</summary>
    public const string InteractionsPath = "/connect/interactions";

    /// <summary>The dynamic client registration path.</summary>
    public const string RegistrationPath = "/connect/register";

    /// <summary>
    /// Maps the interaction endpoints the application's login and consent pages call. <c>login</c> takes the user from
    /// the request's authentication (the application's own access token), so the application decides the scheme:
    /// <c>.RequireAuthorization()</c> on the returned group is not needed, but the default scheme must authenticate it.
    /// Needs an <see cref="IHttpErrorMapper"/> (<c>AddTarsWebHttp…</c>) for the Problem Details.
    /// </summary>
    public static RouteGroupBuilder MapTarsIdentityProviderInteractionEndpoints(this IEndpointRouteBuilder app, string path = InteractionsPath)
    {
        var group = app.MapGroup(path).ExcludeFromDescription();

        group.MapGet("/{id}", async (string id, HttpContext http, InteractionService interactions, IHttpErrorMapper errors) =>
            (await interactions.DescribeAsync(id, ProviderSession.BrowserKey(http), http.RequestAborted)).ToHttpResult(errors));

        group.MapPost("/{id}/login", async (string id, HttpContext http, InteractionService interactions, IHttpErrorMapper errors) =>
        {
            var user = http.User.Identity?.IsAuthenticated == true ? ProviderSession.FromPrincipal(http.User) : null;
            if (user is null)
                return Result<string>.Failure(IdentityProviderErrors.LoginRequired).ToHttpResult(errors);

            var result = await interactions.LoginAsync(id, ProviderSession.BrowserKey(http), user.Subject, user.AuthTime, user.Amr, http.RequestAborted);
            if (result.IsSuccess)
                await ProviderSession.SignInAsync(http, user);
            return Redirect(result, errors);
        });

        group.MapPost("/{id}/consent", async (string id, ConsentRequest body, HttpContext http, InteractionService interactions, IHttpErrorMapper errors) =>
            Redirect(await interactions.ConsentAsync(id, ProviderSession.BrowserKey(http), body.Scopes ?? [], http.RequestAborted), errors));

        group.MapPost("/{id}/abort", async (string id, HttpContext http, InteractionService interactions, IHttpErrorMapper errors) =>
            Redirect(await interactions.AbortAsync(id, ProviderSession.BrowserKey(http), http.RequestAborted), errors));

        return group;
    }

    /// <summary>Maps <c>POST /connect/register</c>, dynamic client registration (RFC 7591).</summary>
    public static RouteHandlerBuilder MapTarsIdentityProviderRegistrationEndpoint(this IEndpointRouteBuilder app, string path = RegistrationPath)
        => app.MapPost(path, async (HttpContext http, ClientRegistrationService registration) =>
        {
            JsonElement body;
            try { body = (await JsonDocument.ParseAsync(http.Request.Body, cancellationToken: http.RequestAborted)).RootElement; }
            catch (JsonException) { return Results.Json(new { error = ClientMetadata.InvalidClientMetadata, error_description = "The body is not JSON." }, statusCode: 400); }

            var authorization = http.Request.Headers.Authorization.ToString();
            var token = authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? authorization[7..].Trim() : null;
            var result = await registration.RegisterAsync(body, token, http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            return Results.Json(result.Body, statusCode: result.Status);
        }).AllowAnonymous().ExcludeFromDescription();

    /// <summary>The consent body: the scopes granted.</summary>
    public sealed record ConsentRequest(IReadOnlyList<string>? Scopes);

    private static IResult Redirect(Result<string> result, IHttpErrorMapper errors)
        => result.IsSuccess ? Results.Ok(new { redirectTo = result.Value }) : result.ToHttpResult(errors);
}
