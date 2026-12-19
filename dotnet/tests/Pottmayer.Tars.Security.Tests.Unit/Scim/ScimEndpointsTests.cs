using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Scim.AspNetCore.DI;
using Pottmayer.Tars.Security.Scim.AspNetCore.Endpoints;
using Pottmayer.Tars.Security.Scim.DI;

namespace Pottmayer.Tars.Security.Tests.Unit.Scim;

/// <summary>The SCIM endpoints over HTTP, with the requests Entra ID and Okta send.</summary>
public sealed class ScimEndpointsTests : IAsyncDisposable
{
    private WebApplication? _app;
    private HttpClient _client = default!;

    private CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask DisposeAsync()
    {
        if (_app is not null)
            await _app.DisposeAsync();
    }

    private async Task StartAsync()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddTarsScimInMemoryUserStore();
        builder.Services.AddTarsScimInMemoryGroupStore();
        builder.Services.AddTarsScimService();
        builder.Services.AddAuthentication(Scoped.Scheme).AddScheme<AuthenticationSchemeOptions, Scoped>(Scoped.Scheme, null);
        builder.Services.AddAuthorization();
        builder.Services.AddTarsScimAuthorizationPolicy();
        _app = builder.Build();
        _app.UseAuthentication();
        _app.UseAuthorization();
        _app.MapTarsScimEndpoints();
        await _app.StartAsync(Ct);
        _client = _app.GetTestClient();
        _client.BaseAddress = new Uri("https://app.example/");
        _client.DefaultRequestHeaders.Add(Scoped.Header, "scim");
    }

    private Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, object? body = null)
    {
        var request = new HttpRequestMessage(method, url);
        if (body is not null)
            request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, ScimEndpoints.ContentType);
        return _client.SendAsync(request, Ct);
    }

    private async Task<JsonNode> JsonAsync(HttpResponseMessage response, HttpStatusCode expected)
    {
        var text = await response.Content.ReadAsStringAsync(Ct);
        response.StatusCode.Should().Be(expected, text);
        return JsonNode.Parse(text)!;
    }

    [Fact]
    public async Task A_directory_provisions_updates_groups_and_removes_a_user()
    {
        await StartAsync();

        // Entra creates the user, with attributes the application doesn't keep.
        var created = await SendAsync(HttpMethod.Post, "/scim/v2/Users", new Dictionary<string, object>
        {
            ["schemas"] = new[] { "urn:ietf:params:scim:schemas:core:2.0:User", "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User" },
            ["externalId"] = "e-1",
            ["userName"] = "Ana@Example.com",
            ["active"] = true,
            ["name"] = new { givenName = "Ana", familyName = "Silva" },
            ["emails"] = new[] { new { value = "ana@example.com", type = "work", primary = true } },
            ["title"] = "Engineer",
            ["urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"] = new { department = "R&D", manager = new { value = "m-1" } },
        });
        created.Content.Headers.ContentType!.MediaType.Should().Be(ScimEndpoints.ContentType);
        var user = await JsonAsync(created, HttpStatusCode.Created);
        var id = user["id"]!.GetValue<string>();
        created.Headers.Location!.ToString().Should().Be($"https://app.example/scim/v2/Users/{id}");
        user["meta"]!["location"]!.GetValue<string>().Should().Be(created.Headers.Location.ToString());
        user.AsObject().ContainsKey("title").Should().BeFalse("an attribute the application doesn't keep is dropped");
        user["urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"]!["department"]!.GetValue<string>().Should().Be("R&D");

        var duplicate = await JsonAsync(await SendAsync(HttpMethod.Post, "/scim/v2/Users", new { userName = "ana@example.com" }), HttpStatusCode.Conflict);
        duplicate["scimType"]!.GetValue<string>().Should().Be("uniqueness");
        duplicate["status"]!.GetValue<string>().Should().Be("409");

        // Entra looks the user up before every change: userName is case-insensitive, externalId is not.
        var found = await JsonAsync(await SendAsync(HttpMethod.Get, "/scim/v2/Users?filter=" + Uri.EscapeDataString("userName eq \"ana@example.com\"")), HttpStatusCode.OK);
        found["totalResults"]!.GetValue<int>().Should().Be(1);
        found["Resources"]![0]!["id"]!.GetValue<string>().Should().Be(id);
        (await JsonAsync(await SendAsync(HttpMethod.Get, "/scim/v2/Users?filter=" + Uri.EscapeDataString("externalId eq \"E-1\"")), HttpStatusCode.OK))["totalResults"]!.GetValue<int>().Should().Be(0);
        (await JsonAsync(await SendAsync(HttpMethod.Get, "/scim/v2/Users?filter=" + Uri.EscapeDataString("nickName eq \"x\"")), HttpStatusCode.BadRequest))["scimType"]!.GetValue<string>().Should().Be("invalidFilter");

        // A group with the user, then the user's read-only groups.
        var group = await JsonAsync(await SendAsync(HttpMethod.Post, "/scim/v2/Groups", new { displayName = "Engineering", members = new[] { new { value = id } } }), HttpStatusCode.Created);
        var groupId = group["id"]!.GetValue<string>();
        var withGroups = await JsonAsync(await SendAsync(HttpMethod.Get, $"/scim/v2/Users/{id}"), HttpStatusCode.OK);
        withGroups["groups"]![0]!["value"]!.GetValue<string>().Should().Be(groupId);

        // Entra deactivates with a PatchOp: "Replace", no path, active as a string.
        var deactivated = await JsonAsync(await SendAsync(HttpMethod.Patch, $"/scim/v2/Users/{id}", new
        {
            schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:PatchOp" },
            Operations = new object[] { new { op = "Replace", path = "active", value = "False" }, new { op = "Replace", value = new Dictionary<string, object> { ["urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department"] = "Ops" } } },
        }), HttpStatusCode.OK);
        deactivated["active"]!.GetValue<bool>().Should().BeFalse();
        deactivated["urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"]!["department"]!.GetValue<string>().Should().Be("Ops");

        // Okta removes the member by a value list.
        var emptied = await JsonAsync(await SendAsync(HttpMethod.Patch, $"/scim/v2/Groups/{groupId}", new
        {
            schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:PatchOp" },
            Operations = new object[] { new { op = "remove", path = "members", value = new[] { new { value = id } } } },
        }), HttpStatusCode.OK);
        emptied.AsObject().ContainsKey("members").Should().BeFalse();

        // PUT replaces: what is left out is cleared.
        var replaced = await JsonAsync(await SendAsync(HttpMethod.Put, $"/scim/v2/Users/{id}", new { userName = "ana@example.com", active = true }), HttpStatusCode.OK);
        replaced.AsObject().ContainsKey("name").Should().BeFalse();
        replaced["id"]!.GetValue<string>().Should().Be(id);

        (await SendAsync(HttpMethod.Delete, $"/scim/v2/Users/{id}")).StatusCode.Should().Be(HttpStatusCode.NoContent);
        var missing = await JsonAsync(await SendAsync(HttpMethod.Get, $"/scim/v2/Users/{id}"), HttpStatusCode.NotFound);
        missing.AsObject().ContainsKey("scimType").Should().BeFalse();
    }

    [Fact]
    public async Task Lists_page_and_discovery_says_what_is_supported()
    {
        await StartAsync();
        for (var i = 0; i < 3; i++)
            await JsonAsync(await SendAsync(HttpMethod.Post, "/scim/v2/Users", new { userName = $"user{i}" }), HttpStatusCode.Created);

        var page = await JsonAsync(await SendAsync(HttpMethod.Get, "/scim/v2/Users?startIndex=2&count=1"), HttpStatusCode.OK);
        page["schemas"]![0]!.GetValue<string>().Should().Be("urn:ietf:params:scim:api:messages:2.0:ListResponse");
        page["totalResults"]!.GetValue<int>().Should().Be(3);
        page["startIndex"]!.GetValue<int>().Should().Be(2);
        page["itemsPerPage"]!.GetValue<int>().Should().Be(1);

        var config = await JsonAsync(await SendAsync(HttpMethod.Get, "/scim/v2/ServiceProviderConfig"), HttpStatusCode.OK);
        config["patch"]!["supported"]!.GetValue<bool>().Should().BeTrue();
        config["filter"]!["maxResults"]!.GetValue<int>().Should().Be(1000);
        config["bulk"]!["supported"]!.GetValue<bool>().Should().BeFalse();
        config["authenticationSchemes"]![0]!["type"]!.GetValue<string>().Should().Be("oauthbearertoken");
        (await JsonAsync(await SendAsync(HttpMethod.Get, "/scim/v2/ResourceTypes"), HttpStatusCode.OK))["totalResults"]!.GetValue<int>().Should().Be(2);
        (await JsonAsync(await SendAsync(HttpMethod.Get, "/scim/v2/Schemas"), HttpStatusCode.OK))["totalResults"]!.GetValue<int>().Should().Be(3);

        var badJson = new HttpRequestMessage(HttpMethod.Post, "/scim/v2/Users") { Content = new StringContent("{", Encoding.UTF8, ScimEndpoints.ContentType) };
        (await JsonAsync(await _client.SendAsync(badJson, Ct), HttpStatusCode.BadRequest))["scimType"]!.GetValue<string>().Should().Be("invalidSyntax");
    }

    [Fact]
    public async Task Without_the_scim_scope_nothing_is_answered()
    {
        await StartAsync();
        _client.DefaultRequestHeaders.Remove(Scoped.Header);
        (await SendAsync(HttpMethod.Get, "/scim/v2/Users")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        _client.DefaultRequestHeaders.Add(Scoped.Header, "openid notes:read");
        (await SendAsync(HttpMethod.Get, "/scim/v2/Users")).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    /// <summary>A caller whose scopes come in a header; none without it.</summary>
    private sealed class Scoped(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public const string Scheme = "Scoped";
        public const string Header = "X-Test-Scope";

        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
            => Task.FromResult(Request.Headers.TryGetValue(Header, out var scope)
                ? AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", "directory"), new Claim("scope", scope.ToString())], Scheme)), Scheme))
                : AuthenticateResult.NoResult());
    }
}
