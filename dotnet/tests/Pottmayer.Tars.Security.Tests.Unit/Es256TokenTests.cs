using System.IdentityModel.Tokens.Jwt;
using System.Security.Cryptography;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Moq;
using Pottmayer.Tars.Security.Identity.Abstractions.Results;
using Pottmayer.Tars.Security.Identity.Abstractions.Token;
using Pottmayer.Tars.Security.Identity.AspNetCore.DI;
using Pottmayer.Tars.Security.Identity.AspNetCore.Endpoints;
using Pottmayer.Tars.Security.Identity.DI;
using Pottmayer.Tars.Security.Identity.Jwt;
using Pottmayer.Tars.Security.Identity.Options;

namespace Pottmayer.Tars.Security.Tests.Unit;

public class Es256TokenTests
{
    private const string Issuer = "https://id.example.com";
    private static readonly string Current = NewKeyPem();
    private static readonly string Retired = NewKeyPem();

    private static string NewKeyPem() => ECDsa.Create(ECCurve.NamedCurves.nistP256).ExportECPrivateKeyPem();

    private static string PublicPem(string privatePem)
    {
        using var key = ECDsa.Create();
        key.ImportFromPem(privatePem);
        return key.ExportSubjectPublicKeyInfoPem();
    }

    private static JwtOptions Jwt(params JwtKeyOptions[] keys) => JwtFor(Issuer, keys);

    private static JwtOptions JwtFor(string issuer, params JwtKeyOptions[] keys) => new()
    {
        Issuer = issuer,
        Audience = "pandora-api",
        ClientId = "pandora-web",
        Keys = keys.Length > 0 ? [.. keys] : [new JwtKeyOptions { KeyId = "k2", PrivateKeyPem = Current }],
    };

    private static IOptionsMonitor<SecurityIdentityOptions> Monitor(JwtOptions jwt)
    {
        var monitor = new Mock<IOptionsMonitor<SecurityIdentityOptions>>();
        monitor.SetupGet(m => m.CurrentValue).Returns(new SecurityIdentityOptions { Jwt = jwt });
        return monitor.Object;
    }

    private static Task<IssuedTokenResult> Issue(JwtOptions jwt) =>
        new JwtTokenIssuer(Monitor(jwt)).IssueAsync(
            new AuthenticationResult { Subject = "user-1", Claims = [] }, TestContext.Current.CancellationToken).AsTask();

    [Fact]
    public async Task Tokens_follow_rfc_9068_and_are_signed_with_es256_by_default()
    {
        var issued = await Issue(Jwt());
        var token = new JwtSecurityTokenHandler().ReadJwtToken(issued.AccessToken);

        token.Header.Alg.Should().Be("ES256");
        token.Header.Typ.Should().Be("at+jwt");
        token.Header.Kid.Should().Be("k2");
        token.Payload["client_id"].Should().Be("pandora-web");
        token.Payload.Should().ContainKeys("iss", "aud", "sub", "jti", "iat", "nbf", "exp");
        token.Id.Should().MatchRegex("^[0-9a-f]{32}$");

        (await new JwtTokenValidator(Monitor(Jwt())).ValidateAsync(issued.AccessToken, TestContext.Current.CancellationToken))
            .Should().NotBeNull();
    }

    [Fact]
    public async Task A_retired_public_key_still_validates_the_tokens_it_signed()
    {
        var before = await Issue(Jwt(new JwtKeyOptions { KeyId = "k1", PrivateKeyPem = Retired }));

        var rotated = Jwt(
            new JwtKeyOptions { KeyId = "k1", PublicKeyPem = PublicPem(Retired) },
            new JwtKeyOptions { KeyId = "k2", PrivateKeyPem = Current });

        (await new JwtTokenValidator(Monitor(rotated)).ValidateAsync(before.AccessToken, TestContext.Current.CancellationToken))
            .Should().NotBeNull();
    }

    [Fact]
    public async Task A_token_without_the_access_token_type_is_rejected()
    {
        // Not disposed: IdentityModel caches the signature provider per key, so the other tests
        // that sign with Current reuse this ECDsa.
        var ecdsa = ECDsa.Create();
        ecdsa.ImportFromPem(Current);
        var handler = new JwtSecurityTokenHandler();
        var token = handler.WriteToken(handler.CreateToken(new SecurityTokenDescriptor
        {
            Issuer = Issuer,
            Audience = "pandora-api",
            Expires = DateTime.UtcNow.AddMinutes(5),
            SigningCredentials = new SigningCredentials(new ECDsaSecurityKey(ecdsa) { KeyId = "k2" }, SecurityAlgorithms.EcdsaSha256),
        }));

        (await new JwtTokenValidator(Monitor(Jwt())).ValidateAsync(token, TestContext.Current.CancellationToken)).Should().BeNull();
    }

    [Fact]
    public void The_jwks_publishes_only_public_keys()
    {
        var jwks = JwtKeys.PublicJwks(Jwt(
            new JwtKeyOptions { KeyId = "k1", PublicKeyPem = PublicPem(Retired) },
            new JwtKeyOptions { KeyId = "k2", PrivateKeyPem = Current }));

        jwks.Select(k => k["kid"]).Should().Equal("k1", "k2");
        jwks.Should().AllSatisfy(k =>
        {
            k["kty"].Should().Be("EC");
            k["crv"].Should().Be("P-256");
            k["alg"].Should().Be("ES256");
            k.Should().NotContainKey("d");
        });
    }

    [Theory]
    [InlineData(null, "*Jwt:Keys needs one key with a PrivateKeyPem*")]
    [InlineData("rsa", "*")]
    [InlineData("two-private", "*Only one Jwt:Keys entry*")]
    public void Unusable_key_configuration_fails_at_startup(string? setup, string message)
    {
        var builder = Host.CreateApplicationBuilder();
        var values = new Dictionary<string, string?>();
        const string keys = $"{SecurityIdentityOptions.SectionName}:Jwt:Keys";
        if (setup == "rsa")
        {
            values[$"{keys}:0:KeyId"] = "r";
            values[$"{keys}:0:PrivateKeyPem"] = RSA.Create(2048).ExportRSAPrivateKeyPem();
        }
        if (setup == "two-private")
        {
            values[$"{keys}:0:KeyId"] = "a";
            values[$"{keys}:0:PrivateKeyPem"] = Current;
            values[$"{keys}:1:KeyId"] = "b";
            values[$"{keys}:1:PrivateKeyPem"] = Retired;
        }
        builder.Configuration.AddInMemoryCollection(values);
        builder.AddTarsIdentityOptions();
        var sp = builder.Services.BuildServiceProvider();

        var act = () => sp.GetRequiredService<IOptions<SecurityIdentityOptions>>().Value;

        act.Should().Throw<OptionsValidationException>();
        JwtKeys.Problem(Bind(values)).Should().Match(message);
    }

    private static JwtOptions Bind(Dictionary<string, string?> values)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(values).Build();
        return config.GetSection($"{SecurityIdentityOptions.SectionName}:Jwt").Get<JwtOptions>() ?? new JwtOptions();
    }

    [Fact]
    public void A_verifier_only_service_reads_keys_from_the_issuer()
    {
        var services = new ServiceCollection();
        services.AddSingleton<IOptionsMonitor<SecurityIdentityOptions>>(Monitor(new JwtOptions
        {
            Issuer = Issuer, Audience = "pandora-api", Authority = Issuer,
        }));
        services.AddAuthentication().AddJwtBearer();
        services.AddTarsIdentityJwtBearerOptionsConfiguration();

        var bearer = services.BuildServiceProvider()
            .GetRequiredService<IOptionsMonitor<JwtBearerOptions>>().Get(IdentityJwtBearerExtensions.DefaultJwtScheme);

        bearer.Authority.Should().Be(Issuer);
        bearer.TokenValidationParameters.ValidTypes.Should().Equal("at+jwt");
        bearer.TokenValidationParameters.ValidAlgorithms.Should().Equal("ES256");
    }

    [Fact]
    public async Task Discovery_and_jwks_are_served_under_the_issuer_path()
    {
        var (discovery, jwks) = await Discover("https://id.example.com/auth/");

        discovery.GetProperty("issuer").GetString().Should().Be("https://id.example.com/auth/");
        discovery.GetProperty("jwks_uri").GetString().Should().Be("https://id.example.com/auth/.well-known/jwks.json");
        jwks.GetProperty("keys")[0].GetProperty("kid").GetString().Should().Be("k2");
    }

    [Fact]
    public async Task Discovery_refuses_hs256()
    {
        var act = () => Discover(Issuer, new JwtOptions { Issuer = Issuer, Algorithm = JwtAlgorithms.HS256, SigningKey = new string('k', 32) });
        (await act.Should().ThrowAsync<InvalidOperationException>()).WithMessage("*asymmetric*");
    }

    private static async Task<(JsonElement Discovery, JsonElement Jwks)> Discover(string issuer, JwtOptions? jwt = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Services.AddSingleton(Monitor(jwt ?? JwtFor(issuer)));
        builder.Services.AddSingleton(Microsoft.Extensions.Options.Options.Create(new SecurityIdentityOptions { Jwt = jwt ?? JwtFor(issuer) }));
        await using var app = builder.Build();
        app.MapTarsIdentityDiscoveryEndpoints();

        var endpoints = ((IEndpointRouteBuilder)app).DataSources.SelectMany(d => d.Endpoints).OfType<RouteEndpoint>().ToList();
        return (await Get("/auth/.well-known/openid-configuration"), await Get("/auth/.well-known/jwks.json"));

        async Task<JsonElement> Get(string path)
        {
            var endpoint = endpoints.Single(e => "/" + e.RoutePattern.RawText!.TrimStart('/') == path);
            var http = new DefaultHttpContext { RequestServices = app.Services };
            http.Response.Body = new MemoryStream();
            await endpoint.RequestDelegate!(http);
            http.Response.Body.Position = 0;
            return JsonDocument.Parse(http.Response.Body).RootElement.Clone();
        }
    }
}
