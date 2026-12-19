using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Pottmayer.Tars.Security.Tests.Unit.IdentityProvider;

public class OpenIddictProviderTests
{
    [Fact]
    public async Task Discovery_is_served_at_both_well_known_paths_with_the_tars_members()
    {
        await using var host = await ProviderHost.StartAsync();

        foreach (var path in new[] { "/.well-known/openid-configuration", "/.well-known/oauth-authorization-server" })
        {
            var json = await host.Client.GetFromJsonAsync<JsonElement>(path, TestContext.Current.CancellationToken);
            json.GetProperty("issuer").GetString().Should().Be(ProviderHost.Issuer);
            json.GetProperty("jwks_uri").GetString().Should().Be("https://id.example/.well-known/jwks.json");
            json.GetProperty("registration_endpoint").GetString().Should().Be("https://id.example/connect/register");
            json.GetProperty("client_id_metadata_document_supported").GetBoolean().Should().BeTrue();
            json.GetProperty("authorization_response_iss_parameter_supported").GetBoolean().Should().BeTrue();
            json.GetProperty("code_challenge_methods_supported").EnumerateArray().Select(e => e.GetString()).Should().Equal("S256");
            json.GetProperty("dpop_signing_alg_values_supported").EnumerateArray().Select(e => e.GetString()).Should().Equal("ES256");
        }
    }

    [Fact]
    public async Task Authorization_code_flow_issues_tars_tokens_and_a_code_works_once()
    {
        await using var host = await ProviderHost.StartAsync();
        var (verifier, challenge) = Pkce.New();

        var callback = await AuthorizeAsync(host, challenge, "openid email notes:read offline_access unknown:scope");
        var query = QueryHelpers.ParseQuery(callback.Query);
        query["state"].ToString().Should().Be("xyz");
        query["iss"].ToString().Should().Be(ProviderHost.Issuer);

        var tokens = await RedeemAsync(host, query["code"]!, verifier);
        tokens.GetProperty("token_type").GetString().Should().Be("Bearer");
        var access = new JsonWebToken(tokens.GetProperty("access_token").GetString());
        access.Typ.Should().Be("at+jwt");
        access.Alg.Should().Be("ES256");
        access.Subject.Should().Be("alice");
        access.Issuer.Should().Be(ProviderHost.Issuer);
        access.GetClaim("client_id").Value.Should().Be("web");
        access.Audiences.Should().Equal("tars");
        access.Id.Should().MatchRegex("^[0-9a-f]{32}$");
        access.GetClaim("scope").Value.Split(' ').Should().BeEquivalentTo(["openid", "email", "notes:read", "offline_access"]);
        access.GetClaim("amr").Value.Should().Be("pwd");

        var id = new JsonWebToken(tokens.GetProperty("id_token").GetString());
        id.GetClaim("nonce").Value.Should().Be("n-1");
        id.Audiences.Should().Equal("web");
        tokens.TryGetProperty("refresh_token", out _).Should().BeTrue();

        var again = await host.Client.PostAsync("/connect/token", CodeForm(query["code"]!, verifier), TestContext.Current.CancellationToken);
        again.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await again.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken)).GetProperty("error").GetString().Should().Be("invalid_grant");
    }

    [Fact]
    public async Task UserInfo_releases_the_claims_of_the_granted_scopes()
    {
        await using var host = await ProviderHost.StartAsync();
        var (verifier, challenge) = Pkce.New();
        var callback = await AuthorizeAsync(host, challenge, "openid email");
        var tokens = await RedeemAsync(host, QueryHelpers.ParseQuery(callback.Query)["code"]!, verifier);

        using var request = new HttpRequestMessage(HttpMethod.Get, "/connect/userinfo");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tokens.GetProperty("access_token").GetString());
        var info = await (await host.Client.SendAsync(request, TestContext.Current.CancellationToken)).Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);

        info.GetProperty("sub").GetString().Should().Be("alice");
        info.GetProperty("email").GetString().Should().Be("alice@example.com");
        info.TryGetProperty("name", out _).Should().BeFalse();
    }

    [Fact]
    public async Task Refresh_tokens_rotate_and_a_reused_one_fails()
    {
        await using var host = await ProviderHost.StartAsync();
        var (verifier, challenge) = Pkce.New();
        var callback = await AuthorizeAsync(host, challenge, "openid offline_access");
        var first = (await RedeemAsync(host, QueryHelpers.ParseQuery(callback.Query)["code"]!, verifier)).GetProperty("refresh_token").GetString()!;

        var second = await RefreshAsync(host, first);
        second.StatusCode.Should().Be(HttpStatusCode.OK);
        var rotated = (await second.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken)).GetProperty("refresh_token").GetString();
        rotated.Should().NotBe(first);

        (await RefreshAsync(host, first)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await RefreshAsync(host, rotated!)).StatusCode.Should().Be(HttpStatusCode.BadRequest, "reusing a refresh token revokes the family");
    }

    [Fact]
    public async Task Codes_and_refresh_tokens_work_over_the_entity_framework_stores()
    {
        using var database = new ProviderSqliteDatabase();
        await using var host = await ProviderHost.StartAsync(services: database.AddStores);
        var (verifier, challenge) = Pkce.New();
        var code = QueryHelpers.ParseQuery((await AuthorizeAsync(host, challenge, "openid offline_access")).Query)["code"]!;
        var first = (await RedeemAsync(host, code, verifier)).GetProperty("refresh_token").GetString()!;

        var second = await RefreshAsync(host, first);
        second.StatusCode.Should().Be(HttpStatusCode.OK);
        var rotated = (await second.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken)).GetProperty("refresh_token").GetString()!;
        (await RefreshAsync(host, first)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await RefreshAsync(host, rotated)).StatusCode.Should().Be(HttpStatusCode.BadRequest, "reusing a refresh token revokes the family");
        (await host.Client.PostAsync("/connect/token", CodeForm(code, verifier), TestContext.Current.CancellationToken))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest, "the code was used");
        database.Count().Should().BeGreaterThan(0, "the artifacts are in the database");
    }

    [Fact]
    public async Task A_second_request_with_the_session_and_consent_skips_the_screens_and_prompt_none_works()
    {
        await using var host = await ProviderHost.StartAsync();
        var (_, challenge) = Pkce.New();
        await AuthorizeAsync(host, challenge, "openid notes:read");

        var response = await host.BrowseAsync(AuthorizeUrl(challenge, "openid notes:read") + "&prompt=none");
        response.StatusCode.Should().Be(HttpStatusCode.Redirect);
        response.Headers.Location!.GetLeftPart(UriPartial.Path).Should().Be(ProviderHost.RedirectUri);
        QueryHelpers.ParseQuery(response.Headers.Location.Query).Should().ContainKey("code");
    }

    [Fact]
    public async Task Prompt_none_without_a_session_answers_login_required()
    {
        await using var host = await ProviderHost.StartAsync();
        var (_, challenge) = Pkce.New();

        var response = await host.BrowseAsync(AuthorizeUrl(challenge, "openid") + "&prompt=none");

        response.StatusCode.Should().Be(HttpStatusCode.Redirect);
        QueryHelpers.ParseQuery(response.Headers.Location!.Query)["error"].ToString().Should().Be("login_required");
    }

    [Fact]
    public async Task A_request_without_pkce_is_refused()
    {
        await using var host = await ProviderHost.StartAsync();

        var response = await host.BrowseAsync($"/connect/authorize?response_type=code&client_id=web&redirect_uri={Uri.EscapeDataString(ProviderHost.RedirectUri)}&scope=openid&nonce=n&state=s");

        // Found before the redirect URI is checked, so shown by the provider rather than redirected.
        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).Should().Contain("invalid_request").And.Contain("code_challenge");
    }

    [Fact]
    public async Task Client_credentials_issue_a_token_whose_subject_is_the_client()
    {
        await using var host = await ProviderHost.StartAsync();

        var tokens = await ClientCredentialsAsync(host, "notes:read");

        var access = new JsonWebToken(tokens.GetProperty("access_token").GetString());
        access.Subject.Should().Be("service");
        access.GetClaim("client_id").Value.Should().Be("service");
        tokens.TryGetProperty("refresh_token", out _).Should().BeFalse();
    }

    [Fact]
    public async Task Token_exchange_keeps_the_subject_and_adds_act()
    {
        await using var host = await ProviderHost.StartAsync();
        var (verifier, challenge) = Pkce.New();
        var callback = await AuthorizeAsync(host, challenge, "openid notes:read");
        var userToken = (await RedeemAsync(host, QueryHelpers.ParseQuery(callback.Query)["code"]!, verifier)).GetProperty("access_token").GetString()!;

        using var request = new HttpRequestMessage(HttpMethod.Post, "/connect/token")
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "urn:ietf:params:oauth:grant-type:token-exchange",
                ["subject_token"] = userToken,
                ["subject_token_type"] = "urn:ietf:params:oauth:token-type:access_token",
                ["resource"] = "https://api.example/mcp",
            }),
        };
        request.Headers.Authorization = Basic();
        var response = await host.Client.SendAsync(request, TestContext.Current.CancellationToken);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK, body.ToString());

        body.GetProperty("issued_token_type").GetString().Should().Be("urn:ietf:params:oauth:token-type:access_token");
        var access = new JsonWebToken(body.GetProperty("access_token").GetString());
        access.Subject.Should().Be("alice");
        access.GetClaim("client_id").Value.Should().Be("service");
        access.Audiences.Should().Equal("https://api.example/mcp");
        JsonDocument.Parse(access.GetClaim("act").Value).RootElement.GetProperty("client_id").GetString().Should().Be("service");
        body.TryGetProperty("refresh_token", out _).Should().BeFalse();
    }

    [Fact]
    public async Task A_resource_indicator_becomes_the_audience_and_an_unknown_one_is_refused()
    {
        await using var host = await ProviderHost.StartAsync();
        var (verifier, challenge) = Pkce.New();

        var callback = await AuthorizeAsync(host, challenge, "openid", "&resource=" + Uri.EscapeDataString("https://api.example/mcp"));
        var access = new JsonWebToken((await RedeemAsync(host, QueryHelpers.ParseQuery(callback.Query)["code"]!, verifier)).GetProperty("access_token").GetString());
        access.Audiences.Should().Equal("https://api.example/mcp");

        var refused = await host.BrowseAsync(AuthorizeUrl(challenge, "openid") + "&resource=" + Uri.EscapeDataString("https://other.example/"));
        var error = refused.Headers.Location is { } location
            ? QueryHelpers.ParseQuery(location.Query)["error"].ToString()
            : await refused.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        error.Should().Contain("invalid_target", $"{refused.StatusCode}");
    }

    [Fact]
    public async Task A_resource_without_a_path_is_accepted_as_configured()
    {
        await using var host = await ProviderHost.StartAsync(new() { ["Tars:Security:IdentityProvider:Resources:1:Uri"] = "https://root.example" });
        var (verifier, challenge) = Pkce.New();

        var callback = await AuthorizeAsync(host, challenge, "openid", "&resource=" + Uri.EscapeDataString("https://root.example"));
        var access = new JsonWebToken((await RedeemAsync(host, QueryHelpers.ParseQuery(callback.Query)["code"]!, verifier)).GetProperty("access_token").GetString());
        access.Audiences.Should().Equal("https://root.example");
    }

    [Fact]
    public async Task A_dpop_proof_binds_the_access_token_to_its_key()
    {
        await using var host = await ProviderHost.StartAsync();
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);

        using var request = new HttpRequestMessage(HttpMethod.Post, "/connect/token")
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string> { ["grant_type"] = "client_credentials" }),
        };
        request.Headers.Authorization = Basic();
        request.Headers.Add("DPoP", DpopProof(key, "https://id.example/connect/token"));
        var response = await host.Client.SendAsync(request, TestContext.Current.CancellationToken);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK, body.ToString());

        body.GetProperty("token_type").GetString().Should().Be("DPoP");
        var cnf = JsonDocument.Parse(new JsonWebToken(body.GetProperty("access_token").GetString()).GetClaim("cnf").Value).RootElement;
        cnf.GetProperty("jkt").GetString().Should().Be(Base64UrlEncoder.Encode(new ECDsaSecurityKey(key).ComputeJwkThumbprint()));
    }

    [Fact]
    public async Task The_resource_publishes_its_metadata_and_its_challenge_points_to_it()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await ProviderHost.StartAsync();

        var metadata = await host.Client.GetFromJsonAsync<JsonElement>("/.well-known/oauth-protected-resource/mcp", ct);
        metadata.GetProperty("resource").GetString().Should().Be(ProviderHost.Resource);
        metadata.GetProperty("authorization_servers")[0].GetString().Should().Be(ProviderHost.Issuer);
        metadata.GetProperty("scopes_supported")[0].GetString().Should().Be("notes:read");

        var anonymous = await host.Client.GetAsync("/mcp", ct);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        anonymous.Headers.WwwAuthenticate.ToString().Should().Be("Bearer resource_metadata=\"https://api.example/.well-known/oauth-protected-resource/mcp\"");

        using var forged = new HttpRequestMessage(HttpMethod.Get, "/mcp") { Headers = { Authorization = new("Bearer", "not.a.token") } };
        (await host.Client.SendAsync(forged, ct)).Headers.WwwAuthenticate.ToString().Should().EndWith(", error=\"invalid_token\"");

        var token = (await ClientCredentialsAsync(host, "notes:read", ProviderHost.Resource)).GetProperty("access_token").GetString();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/mcp") { Headers = { Authorization = new("Bearer", token) } };
        var response = await host.Client.SendAsync(request, ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK, "a token issued for the resource's URL is accepted");
        (await response.Content.ReadAsStringAsync(ct)).Should().Be("service");
    }

    [Fact]
    public async Task A_dpop_bound_token_works_at_the_resource_only_with_a_fresh_proof_of_its_key()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await ProviderHost.StartAsync();
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var tokenRequest = new HttpRequestMessage(HttpMethod.Post, "/connect/token")
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string> { ["grant_type"] = "client_credentials", ["resource"] = ProviderHost.Resource }),
        };
        tokenRequest.Headers.Authorization = Basic();
        tokenRequest.Headers.Add("DPoP", DpopProof(key, "https://id.example/connect/token"));
        var token = (await (await host.Client.SendAsync(tokenRequest, ct)).Content.ReadFromJsonAsync<JsonElement>(ct)).GetProperty("access_token").GetString()!;

        Task<HttpResponseMessage> CallAsync(string scheme, string? proof)
        {
            var request = new HttpRequestMessage(HttpMethod.Get, "/mcp") { Headers = { Authorization = new(scheme, token) } };
            if (proof is not null)
                request.Headers.Add("DPoP", proof);
            return host.Client.SendAsync(request, ct);
        }

        var proof = DpopProof(key, "https://id.example/mcp", "GET", token);
        (await CallAsync("Bearer", proof)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a bound token never goes as Bearer");
        (await CallAsync("DPoP", null)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the proof is missing");
        using var other = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        (await CallAsync("DPoP", DpopProof(other, "https://id.example/mcp", "GET", token))).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "another key");
        (await CallAsync("DPoP", DpopProof(key, "https://id.example/mcp", "GET"))).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "no ath");
        (await CallAsync("DPoP", proof)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await CallAsync("DPoP", proof)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a proof works once");
    }

    [Fact]
    public async Task A_replayed_dpop_proof_is_refused()
    {
        await using var host = await ProviderHost.StartAsync();
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var proof = DpopProof(key, "https://id.example/connect/token");

        HttpRequestMessage Request()
        {
            var request = new HttpRequestMessage(HttpMethod.Post, "/connect/token")
            {
                Content = new FormUrlEncodedContent(new Dictionary<string, string> { ["grant_type"] = "client_credentials" }),
            };
            request.Headers.Authorization = Basic();
            request.Headers.Add("DPoP", proof);
            return request;
        }

        (await host.Client.SendAsync(Request(), TestContext.Current.CancellationToken)).StatusCode.Should().Be(HttpStatusCode.OK);
        var replay = await host.Client.SendAsync(Request(), TestContext.Current.CancellationToken);
        (await replay.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken)).GetProperty("error").GetString().Should().Be("invalid_dpop_proof");
    }

    [Fact]
    public async Task Device_flow_goes_through_verify_and_an_interaction()
    {
        await using var host = await ProviderHost.StartAsync();
        var device = await (await host.Client.PostAsync("/connect/device", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["client_id"] = "web",
            ["scope"] = "openid notes:read",
        }), TestContext.Current.CancellationToken)).Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);
        device.GetProperty("verification_uri").GetString().Should().Be("https://id.example/connect/verify");
        var userCode = device.GetProperty("user_code").GetString()!;
        userCode.Should().MatchRegex("^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$");

        var poll = new Dictionary<string, string>
        {
            ["grant_type"] = "urn:ietf:params:oauth:grant-type:device_code",
            ["device_code"] = device.GetProperty("device_code").GetString()!,
            ["client_id"] = "web",
        };
        var pending = await host.Client.PostAsync("/connect/token", new FormUrlEncodedContent(poll), TestContext.Current.CancellationToken);
        (await pending.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken)).GetProperty("error").GetString().Should().Be("authorization_pending");

        (await host.BrowseAsync("/connect/verify")).Headers.Location!.AbsoluteUri.Should().Be("https://app.example/device");
        (await host.BrowseAsync("/connect/verify?user_code=BBBBBBBB")).Headers.Location!.Query.Should().Be("?error=invalid_user_code");

        var verify = await host.BrowseAsync("/connect/verify?user_code=" + Uri.EscapeDataString(userCode.ToLowerInvariant()));
        verify.StatusCode.Should().Be(HttpStatusCode.Redirect, await verify.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        var done = await host.CompleteInteractionAsync(verify.Headers.Location!, "alice", ["openid", "notes:read"]);
        done.AbsoluteUri.Should().Be("https://app.example/device?result=approved");

        var tokens = await host.Client.PostAsync("/connect/token", new FormUrlEncodedContent(poll), TestContext.Current.CancellationToken);
        var body = await tokens.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);
        tokens.StatusCode.Should().Be(HttpStatusCode.OK, body.ToString());
        new JsonWebToken(body.GetProperty("access_token").GetString()).Subject.Should().Be("alice");
    }

    [Fact]
    public async Task A_registered_client_can_start_an_authorization()
    {
        await using var host = await ProviderHost.StartAsync();

        var registered = await host.Client.PostAsJsonAsync("/connect/register", new Dictionary<string, object>
        {
            ["redirect_uris"] = new[] { "https://claude.ai/api/mcp/auth_callback" },
            ["client_name"] = "Claude",
            ["token_endpoint_auth_method"] = "none",
        }, TestContext.Current.CancellationToken);
        var client = await registered.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);
        registered.StatusCode.Should().Be(HttpStatusCode.Created, client.ToString());

        var (_, challenge) = Pkce.New();
        var response = await host.BrowseAsync($"/connect/authorize?response_type=code&client_id={client.GetProperty("client_id").GetString()}"
            + $"&redirect_uri={Uri.EscapeDataString("https://claude.ai/api/mcp/auth_callback")}&scope=openid&nonce=n&state=s&code_challenge={challenge}&code_challenge_method=S256");

        response.StatusCode.Should().Be(HttpStatusCode.Redirect, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        response.Headers.Location!.GetLeftPart(UriPartial.Path).Should().Be("https://app.example/login");
    }

    private static string DpopProof(ECDsa key, string url, string method = "POST", string? accessToken = null)
    {
        var p = key.ExportParameters(false);
        return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            TokenType = "dpop+jwt",
            SigningCredentials = new SigningCredentials(new ECDsaSecurityKey(key), SecurityAlgorithms.EcdsaSha256),
            AdditionalHeaderClaims = new Dictionary<string, object>
            {
                ["jwk"] = new Dictionary<string, string> { ["kty"] = "EC", ["crv"] = "P-256", ["x"] = Base64UrlEncoder.Encode(p.Q.X), ["y"] = Base64UrlEncoder.Encode(p.Q.Y) },
            },
            Claims = new Dictionary<string, object>
            {
                ["jti"] = Guid.NewGuid().ToString("N"),
                ["htm"] = method,
                ["htu"] = url,
                ["iat"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            }.Concat(accessToken is null ? [] : [new("ath", Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(accessToken))))])
             .ToDictionary(),
        });
    }

    private static string AuthorizeUrl(string challenge, string scope)
        => $"/connect/authorize?response_type=code&client_id=web&redirect_uri={Uri.EscapeDataString(ProviderHost.RedirectUri)}"
            + $"&scope={Uri.EscapeDataString(scope)}&state=xyz&nonce=n-1&code_challenge={challenge}&code_challenge_method=S256";

    private static async Task<Uri> AuthorizeAsync(ProviderHost host, string challenge, string scope, string extra = "")
    {
        var response = await host.BrowseAsync(AuthorizeUrl(challenge, scope) + extra);
        response.StatusCode.Should().Be(HttpStatusCode.Redirect, await response.Content.ReadAsStringAsync());
        var location = response.Headers.Location!;
        if (location.GetLeftPart(UriPartial.Path) == ProviderHost.RedirectUri)
            return location;
        var granted = scope.Split(' ').Where(s => s != "unknown:scope").ToList();
        return await host.CompleteInteractionAsync(location, "alice", granted);
    }

    private static FormUrlEncodedContent CodeForm(string code, string verifier) => new(new Dictionary<string, string>
    {
        ["grant_type"] = "authorization_code",
        ["code"] = code,
        ["redirect_uri"] = ProviderHost.RedirectUri,
        ["client_id"] = "web",
        ["code_verifier"] = verifier,
    });

    private static async Task<JsonElement> RedeemAsync(ProviderHost host, string code, string verifier)
    {
        var response = await host.Client.PostAsync("/connect/token", CodeForm(code, verifier));
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        response.StatusCode.Should().Be(HttpStatusCode.OK, body.ToString());
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        return body;
    }

    private static Task<HttpResponseMessage> RefreshAsync(ProviderHost host, string refreshToken)
        => host.Client.PostAsync("/connect/token", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["refresh_token"] = refreshToken,
            ["client_id"] = "web",
        }));

    private static async Task<JsonElement> ClientCredentialsAsync(ProviderHost host, string scope, string? resource = null)
    {
        var form = new Dictionary<string, string> { ["grant_type"] = "client_credentials", ["scope"] = scope };
        if (resource is not null)
            form["resource"] = resource;
        using var request = new HttpRequestMessage(HttpMethod.Post, "/connect/token") { Content = new FormUrlEncodedContent(form) };
        request.Headers.Authorization = Basic();
        var response = await host.Client.SendAsync(request);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        response.StatusCode.Should().Be(HttpStatusCode.OK, body.ToString());
        return body;
    }

    private static AuthenticationHeaderValue Basic()
        => new("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes($"service:{ProviderHost.ServiceSecret}")));
}
