using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Security.Identity.ProofOfPossession;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>The DPoP and mutual TLS parts of spec/conformance/identity-provider.json.</summary>
public class ProofOfPossessionConformanceTests
{
    private const string File = "identity-provider.json";

    public static TheoryData<string> TokenProofs => ConformanceVectors.Cases(File, "dpopToken");
    public static TheoryData<string> ResourceProofs => ConformanceVectors.Cases(File, "dpopResource");
    public static TheoryData<string> Certificates => ConformanceVectors.Cases(File, "certificates");

    [Theory]
    [MemberData(nameof(TokenProofs))]
    public async Task Checks_proofs_at_the_token_endpoint(string json)
    {
        var v = ConformanceVectors.Load(File);
        var c = JsonDocument.Parse(json).RootElement;
        var result = await DpopProofs.ValidateAsync(
            c.GetProperty("proof").GetString()!, "POST", new Uri(v.GetProperty("tokenUrl").GetString()!), Now(v), Lifetime(v));
        Expect(c, result, result.Jkt);
    }

    [Theory]
    [MemberData(nameof(ResourceProofs))]
    public async Task Checks_proofs_at_a_resource(string json)
    {
        var v = ConformanceVectors.Load(File);
        var c = JsonDocument.Parse(json).RootElement;
        var result = await DpopProofs.ValidateAsync(
            c.GetProperty("proof").GetString()!, "GET", new Uri(c.GetProperty("url").GetString()!), Now(v), Lifetime(v),
            v.GetProperty("accessToken").GetString());
        // At a resource, the proof's key must also be the token's cnf.jkt.
        var bound = result.IsValid && result.Jkt == c.GetProperty("jkt").GetString();
        Expect(c, result with { IsValid = bound }, result.Jkt);
    }

    [Theory]
    [MemberData(nameof(Certificates))]
    public void Computes_certificate_confirmations(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var fromHeader = ClientCertificates.FromHeader(c.GetProperty("clientCertHeader").GetString())!;
        ClientCertificates.Thumbprint(fromHeader).Should().Be(c.GetProperty("x5t#S256").GetString());
        ClientCertificates.SubjectMatches(fromHeader, c.GetProperty("subjectDn").GetString()!).Should().BeTrue();
        ClientCertificates.SubjectMatches(fromHeader, "CN=someone-else,O=Tars Example").Should().BeFalse();
    }

    private static void Expect(JsonElement c, DpopProofResult result, string? jkt)
    {
        var reason = c.GetProperty("reason").GetString();
        if (c.TryGetProperty("fails", out _))
            result.IsValid.Should().BeFalse(reason);
        else
        {
            result.IsValid.Should().BeTrue($"{reason}: {result.Error}");
            jkt.Should().Be(c.GetProperty("jkt").GetString());
        }
    }

    private static DateTimeOffset Now(JsonElement v) => DateTimeOffset.FromUnixTimeSeconds(v.GetProperty("now").GetInt64());
    private static TimeSpan Lifetime(JsonElement v) => TimeSpan.FromSeconds(v.GetProperty("proofLifetimeSeconds").GetInt32());
}
