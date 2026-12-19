using System.Net;
using AwesomeAssertions;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Pottmayer.Tars.Core.Localization.DI;
using Pottmayer.Tars.Security.Identity.AspNetCore.DI;
using Pottmayer.Tars.Security.Identity.AspNetCore.Endpoints;
using Pottmayer.Tars.Security.Identity.DI;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.AspNetCore.DI;
using Pottmayer.Tars.Security.Identity.Provider.AspNetCore.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.DI;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.DI;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;
using Pottmayer.Tars.Web.Http.DI;

namespace Pottmayer.Tars.Security.Tests.Unit.IdentityProvider;

/// <summary>
/// The whole provider in a test server, and a browser for it: it keeps cookies and doesn't follow redirects. The
/// application's own login is a header, <c>X-Test-User</c>.
/// </summary>
internal sealed class ProviderHost : IAsyncDisposable
{
    public const string Issuer = "https://id.example/";
    public const string RedirectUri = "https://app.example/cb";
    public const string Resource = "https://api.example/mcp";
    public const string ServiceSecret = "service-secret-0123456789";

    private readonly WebApplication _app;
    private readonly Dictionary<string, string> _cookies = [];

    public HttpClient Client { get; }

    private ProviderHost(WebApplication app)
    {
        _app = app;
        Client = app.GetTestClient();
        Client.BaseAddress = new Uri(Issuer);
    }

    public IServiceProvider Services => _app.Services;

    public static async Task<ProviderHost> StartAsync(Dictionary<string, string?>? settings = null, Action<IServiceCollection>? services = null, Action<WebApplication>? endpoints = null)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Tars:Security:Identity:Jwt:Issuer"] = Issuer,
            ["Tars:Security:Identity:Jwt:Keys:0:KeyId"] = "k1",
            ["Tars:Security:Identity:Jwt:Keys:0:PrivateKeyPem"] = key.ExportPkcs8PrivateKeyPem(),
            ["Tars:Security:IdentityProvider:EncryptionKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
            ["Tars:Security:IdentityProvider:LoginUrl"] = "https://app.example/login",
            ["Tars:Security:IdentityProvider:ConsentUrl"] = "https://app.example/consent",
            ["Tars:Security:IdentityProvider:DeviceUrl"] = "https://app.example/device",
            ["Tars:Security:IdentityProvider:Scopes:0:Name"] = "notes:read",
            ["Tars:Security:IdentityProvider:Scopes:0:Description"] = "Read your notes",
            ["Tars:Security:IdentityProvider:Resources:0:Uri"] = "https://api.example/mcp",
            ["Tars:Security:IdentityProvider:Clients:0:ClientId"] = "web",
            ["Tars:Security:IdentityProvider:Clients:0:RedirectUris:0"] = RedirectUri,
            ["Tars:Security:IdentityProvider:Clients:0:GrantTypes:0"] = GrantTypes.AuthorizationCode,
            ["Tars:Security:IdentityProvider:Clients:0:GrantTypes:1"] = GrantTypes.RefreshToken,
            ["Tars:Security:IdentityProvider:Clients:0:GrantTypes:2"] = GrantTypes.DeviceCode,
            ["Tars:Security:IdentityProvider:Clients:1:ClientId"] = "service",
            ["Tars:Security:IdentityProvider:Clients:1:ClientSecret"] = ServiceSecret,
            ["Tars:Security:IdentityProvider:Clients:1:TokenEndpointAuthMethod"] = ClientAuthMethods.ClientSecretBasic,
            ["Tars:Security:IdentityProvider:Clients:1:GrantTypes:0"] = GrantTypes.ClientCredentials,
            ["Tars:Security:IdentityProvider:Clients:1:GrantTypes:1"] = GrantTypes.TokenExchange,
            ["Tars:Security:IdentityProvider:Clients:1:Scopes:0"] = "notes:read",
            // The same application is also the resource the tokens are for, as an MCP server would be.
            ["Tars:Security:Identity:ProtectedResource:Resource"] = Resource,
            ["Tars:Security:Identity:ProtectedResource:AuthorizationServers:0"] = Issuer,
            ["Tars:Security:Identity:ProtectedResource:Scopes:0"] = "notes:read",
        });
        if (settings is not null)
            builder.Configuration.AddInMemoryCollection(settings);

        builder.AddTarsIdentityOptions();
        builder.AddTarsIdentityProviderOptions();
        builder.AddTarsIdentityAspNetCoreOptions();
        builder.Services.AddSingleton(TimeProvider.System);
        services?.Invoke(builder.Services);   // registered first: TryAdd keeps them over the in-memory stores
        builder.Services.AddTarsLocalization().AddTarsDefaultHttpErrorMapper()
            .AddTarsIdentityInMemoryDpopReplayStore()
            .AddTarsIdentityProviderInMemoryClientStore()
            .AddTarsIdentityProviderInMemoryConsentStore()
            .AddTarsIdentityProviderInMemoryArtifactStore()
            .AddTarsIdentityProviderClientDirectory()
            .AddTarsIdentityProviderClientIdMetadataDocumentHttpClient()
            .AddTarsIdentityProviderClientIdMetadataDocumentFetcher()
            .AddTarsIdentityProviderClientRegistration()
            .AddTarsIdentityProviderInteractions()
            .AddTarsIdentityProviderOpenIddict(server => server.UseAspNetCore().DisableTransportSecurityRequirement())
            .AddSingleton<IProviderUserService, Users>();
        builder.Services.AddAuthentication(TestUser.Scheme)
            .AddScheme<AuthenticationSchemeOptions, TestUser>(TestUser.Scheme, null)
            .AddTarsIdentityProviderSession()
            .AddJwtBearer(o => o.ConfigureTarsIdentityProblemResponses());
        builder.Services.AddTarsIdentityJwtBearerOptionsConfiguration();
        builder.Services.AddAuthorization();

        var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        app.MapTarsIdentityProviderProtocolEndpoints();
        app.MapTarsIdentityProviderInteractionEndpoints();
        app.MapTarsIdentityProviderRegistrationEndpoint();
        app.MapTarsProtectedResourceMetadata();
        app.MapGet("/mcp", (ClaimsPrincipal user) => user.FindFirst("sub")?.Value ?? user.FindFirst(ClaimTypes.NameIdentifier)!.Value)
            .RequireAuthorization(new AuthorizeAttribute { AuthenticationSchemes = "Bearer" });
        endpoints?.Invoke(app);
        await app.StartAsync();
        return new ProviderHost(app);
    }

    /// <summary>Sends a request as the browser: with its cookies, keeping the ones set.</summary>
    public async Task<HttpResponseMessage> BrowseAsync(HttpRequestMessage request, string? user = null)
    {
        if (_cookies.Count > 0)
            request.Headers.Add("Cookie", string.Join("; ", _cookies.Select(c => $"{c.Key}={c.Value}")));
        if (user is not null)
            request.Headers.Add(TestUser.Header, user);
        var response = await Client.SendAsync(request);
        if (response.Headers.TryGetValues("Set-Cookie", out var cookies))
            foreach (var cookie in cookies)
            {
                var pair = cookie.Split(';')[0].Split('=', 2);
                _cookies[pair[0]] = pair[1];
            }
        return response;
    }

    public Task<HttpResponseMessage> BrowseAsync(string url, string? user = null)
        => BrowseAsync(new HttpRequestMessage(HttpMethod.Get, url), user);

    /// <summary>Signs <paramref name="user"/> in and grants <paramref name="scopes"/>, from an interaction page URL to the redirect back.</summary>
    public async Task<Uri> CompleteInteractionAsync(Uri page, string user, IReadOnlyList<string>? scopes)
    {
        var id = QueryHelpers.ParseQuery(page.Query)["interaction"].ToString();
        var next = page;
        if (page.AbsolutePath == "/login")
            next = await PostInteraction($"/connect/interactions/{id}/login", null, user);
        if (next.AbsolutePath == "/consent")
            next = await PostInteraction($"/connect/interactions/{id}/consent", new { scopes }, user);
        var resumed = await BrowseAsync(next.PathAndQuery);
        resumed.StatusCode.Should().Be(HttpStatusCode.Redirect, await resumed.Content.ReadAsStringAsync());
        return resumed.Headers.Location!;
    }

    private async Task<Uri> PostInteraction(string path, object? body, string user)
    {
        var response = await BrowseAsync(new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(body ?? new { }) }, user);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        return new Uri(json.GetProperty("redirectTo").GetString()!);
    }

    public async ValueTask DisposeAsync()
    {
        Client.Dispose();
        await _app.DisposeAsync();
    }

    private sealed class Users : IProviderUserService
    {
        public Task<ProviderUser?> FindAsync(string subject, CancellationToken cancellationToken = default)
            => Task.FromResult<ProviderUser?>(subject == "blocked"
                ? new ProviderUser(subject, false, new Dictionary<string, object?>())
                : new ProviderUser(subject, true, new Dictionary<string, object?> { ["email"] = $"{subject}@example.com", ["email_verified"] = true, ["name"] = subject }));
    }

    /// <summary>The application's own sign-in, reduced to a header.</summary>
    private sealed class TestUser(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public const string Scheme = "test";
        public const string Header = "X-Test-User";

        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (!Request.Headers.TryGetValue(Header, out var user))
                return Task.FromResult(AuthenticateResult.NoResult());
            var identity = new ClaimsIdentity([new Claim("sub", user.ToString()), new Claim("amr", "pwd")], Scheme);
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme)));
        }
    }
}

internal static class Pkce
{
    public static (string Verifier, string Challenge) New()
    {
        var verifier = Microsoft.AspNetCore.WebUtilities.Base64UrlTextEncoder.Encode(RandomNumberGenerator.GetBytes(32));
        return (verifier, Microsoft.AspNetCore.WebUtilities.Base64UrlTextEncoder.Encode(SHA256.HashData(System.Text.Encoding.ASCII.GetBytes(verifier))));
    }
}
