using System.Reflection;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Pottmayer.Tars.Security.Identity.Jwt;
using Pottmayer.Tars.Security.Identity.Options;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>
/// spec/conformance/tokens.json against the validation parameters Tars gives the JWT bearer handler, on a service that
/// only verifies: keys from the issuer's JWKS, the clock at the vectors' instant.
/// </summary>
public class TokenConformanceTests
{
    private const string File = "tokens.json";

    public static TheoryData<string> Cases => ConformanceVectors.Cases(File);

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task Verifies_as_the_spec_says(string json)
    {
        var vectors = ConformanceVectors.Load(File);
        var c = JsonDocument.Parse(json).RootElement;
        var parameters = JwtKeys.ValidationParameters(new JwtOptions
        {
            Issuer = vectors.GetProperty("issuer").GetString()!,
            Audience = vectors.GetProperty("audience").GetString()!,
            Algorithm = vectors.GetProperty("algorithms")[0].GetString()!,
            ClockSkew = TimeSpan.FromSeconds(vectors.GetProperty("clockSkewSeconds").GetInt32()),
            Authority = vectors.GetProperty("issuer").GetString(),
        });
        parameters.IssuerSigningKeys = new JsonWebKeySet(vectors.GetProperty("jwks").GetRawText()).GetSigningKeys();
        // The clock the handler reads; the property is internal in Microsoft.IdentityModel 8.x.
        typeof(TokenValidationParameters).GetProperty("TimeProvider", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!
            .SetValue(parameters, new At(DateTimeOffset.FromUnixTimeSeconds(vectors.GetProperty("now").GetInt64())));

        var result = await new JsonWebTokenHandler().ValidateTokenAsync(c.GetProperty("token").GetString(), parameters);

        if (c.TryGetProperty("fails", out _))
            result.IsValid.Should().BeFalse(c.GetProperty("reason").GetString());
        else
        {
            result.IsValid.Should().BeTrue($"{c.GetProperty("reason").GetString()}: {result.Exception?.Message}");
            result.Claims["sub"].Should().Be(c.GetProperty("sub").GetString());
        }
    }

    private sealed class At(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
