using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Pottmayer.Tars.Security.Scim.Abstractions;
using Pottmayer.Tars.Security.Scim;

namespace Pottmayer.Tars.Security.Scim.AspNetCore.Endpoints;

/// <summary>The SCIM 2.0 endpoints of spec/scim.md.</summary>
public static class ScimEndpoints
{
    public const string DefaultPattern = "/scim/v2";
    public const string PolicyName = "Tars.Scim";
    public const string Scope = "scim";
    public const string ContentType = "application/scim+json";

    /// <summary>
    /// Maps <c>/Users</c>, <c>/Groups</c>, <c>/ServiceProviderConfig</c>, <c>/ResourceTypes</c> and <c>/Schemas</c> under
    /// <paramref name="pattern"/>, behind the <see cref="PolicyName"/> policy (<c>AddTarsScimAuthorizationPolicy</c>).
    /// Needs <c>AddTarsScimService</c>.
    /// </summary>
    public static RouteGroupBuilder MapTarsScimEndpoints(this IEndpointRouteBuilder app, string pattern = DefaultPattern)
    {
        ArgumentNullException.ThrowIfNull(app);
        var scim = app.MapGroup(pattern).RequireAuthorization(PolicyName).ExcludeFromDescription();
        string Base(HttpContext h) => $"{h.Request.Scheme}://{h.Request.Host}{h.Request.PathBase}{pattern.TrimEnd('/')}";

        scim.MapGet("/Users", (HttpContext h, ScimService s, string? filter, int? startIndex, int? count)
            => Run(h, () => s.ListUsersAsync(filter, startIndex, count, Base(h), h.RequestAborted)));
        scim.MapPost("/Users", (HttpContext h, ScimService s)
            => Run(h, async () => await s.CreateUserAsync(await BodyAsync(h), Base(h), h.RequestAborted), StatusCodes.Status201Created));
        scim.MapGet("/Users/{id}", (HttpContext h, ScimService s, string id) => Run(h, () => s.GetUserAsync(id, Base(h), h.RequestAborted)));
        scim.MapPut("/Users/{id}", (HttpContext h, ScimService s, string id)
            => Run(h, async () => await s.ReplaceUserAsync(id, await BodyAsync(h), Base(h), h.RequestAborted)));
        scim.MapPatch("/Users/{id}", (HttpContext h, ScimService s, string id)
            => Run(h, async () => await s.PatchUserAsync(id, await BodyAsync(h), Base(h), h.RequestAborted)));
        scim.MapDelete("/Users/{id}", (HttpContext h, ScimService s, string id)
            => Run(h, async () => { await s.DeleteUserAsync(id, h.RequestAborted); return (JsonObject?)null; }, StatusCodes.Status204NoContent));

        scim.MapGet("/Groups", (HttpContext h, ScimService s, string? filter, int? startIndex, int? count)
            => Run(h, () => s.ListGroupsAsync(filter, startIndex, count, Base(h), h.RequestAborted)));
        scim.MapPost("/Groups", (HttpContext h, ScimService s)
            => Run(h, async () => await s.CreateGroupAsync(await BodyAsync(h), Base(h), h.RequestAborted), StatusCodes.Status201Created));
        scim.MapGet("/Groups/{id}", (HttpContext h, ScimService s, string id) => Run(h, () => s.GetGroupAsync(id, Base(h), h.RequestAborted)));
        scim.MapPut("/Groups/{id}", (HttpContext h, ScimService s, string id)
            => Run(h, async () => await s.ReplaceGroupAsync(id, await BodyAsync(h), Base(h), h.RequestAborted)));
        scim.MapPatch("/Groups/{id}", (HttpContext h, ScimService s, string id)
            => Run(h, async () => await s.PatchGroupAsync(id, await BodyAsync(h), Base(h), h.RequestAborted)));
        scim.MapDelete("/Groups/{id}", (HttpContext h, ScimService s, string id)
            => Run(h, async () => { await s.DeleteGroupAsync(id, h.RequestAborted); return (JsonObject?)null; }, StatusCodes.Status204NoContent));

        scim.MapGet("/ServiceProviderConfig", (HttpContext h) => WriteAsync(h, StatusCodes.Status200OK, ScimDiscovery.ServiceProviderConfig(Base(h))));
        scim.MapGet("/ResourceTypes", (HttpContext h) => WriteAsync(h, StatusCodes.Status200OK, ScimDiscovery.ResourceTypes(Base(h))));
        scim.MapGet("/Schemas", (HttpContext h) => WriteAsync(h, StatusCodes.Status200OK, ScimDiscovery.Schemas(Base(h))));
        return scim;
    }

    private static async Task<JsonNode?> BodyAsync(HttpContext http)
    {
        try { return await JsonNode.ParseAsync(http.Request.Body, cancellationToken: http.RequestAborted).ConfigureAwait(false); }
        catch (JsonException) { throw new ScimException(400, ScimErrorTypes.InvalidSyntax, "The body is not JSON."); }
    }

    private static async Task Run<T>(HttpContext http, Func<Task<T>> work, int status = StatusCodes.Status200OK) where T : JsonNode?
    {
        JsonObject? body;
        try
        {
            body = await work().ConfigureAwait(false) as JsonObject;
        }
        catch (ScimException e)
        {
            status = e.Status;
            body = new JsonObject { ["schemas"] = new JsonArray(ScimSchemas.Error), ["status"] = e.Status.ToString(System.Globalization.CultureInfo.InvariantCulture), ["detail"] = e.Message };
            if (e.ScimType is not null)
                body["scimType"] = e.ScimType;
        }
        await WriteAsync(http, status, body).ConfigureAwait(false);
    }

    private static async Task WriteAsync(HttpContext http, int status, JsonObject? body)
    {
        http.Response.StatusCode = status;
        if (body is null)
            return;
        if (status == StatusCodes.Status201Created && body["meta"]?["location"]?.GetValue<string>() is { } location)
            http.Response.Headers.Location = location;
        http.Response.ContentType = ContentType;
        await http.Response.WriteAsync(body.ToJsonString(), http.RequestAborted).ConfigureAwait(false);
    }
}
