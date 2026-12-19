using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Security.Identity.Discovery;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>The protocol rules of spec/conformance/identity-provider.json (DPoP and mutual TLS are in ProofOfPossessionConformanceTests).</summary>
public class IdentityProviderConformanceTests
{
    private const string File = "identity-provider.json";

    public static TheoryData<string> PkceCases => ConformanceVectors.Cases(File, "pkce");
    public static TheoryData<string> RedirectCases => ConformanceVectors.Cases(File, "redirectUris");
    public static TheoryData<string> RegistrableCases => ConformanceVectors.Cases(File, "registrableRedirectUris");
    public static TheoryData<string> MetadataDocumentCases => ConformanceVectors.Cases(File, "clientIdMetadataUrls");
    public static TheoryData<string> ResourceMetadataCases => ConformanceVectors.Cases(File, "resourceMetadataUrls");
    public static TheoryData<string> ServerMetadataCases => ConformanceVectors.Cases(File, "authorizationServerMetadataUrls");

    [Theory]
    [MemberData(nameof(PkceCases))]
    public void Computes_pkce_challenges(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var verifier = c.GetProperty("verifier").GetString()!;
        if (c.TryGetProperty("fails", out _))
            Pkce.IsValidVerifier(verifier).Should().BeFalse(c.GetProperty("reason").GetString());
        else
        {
            Pkce.Challenge(verifier).Should().Be(c.GetProperty("challenge").GetString());
            Pkce.Verify(verifier, c.GetProperty("challenge").GetString()!).Should().BeTrue();
        }
    }

    [Theory]
    [MemberData(nameof(RedirectCases))]
    public void Matches_redirect_uris(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        RedirectUris.Matches(c.GetProperty("registered").GetString()!, c.GetProperty("requested").GetString()!)
            .Should().Be(c.GetProperty("matches").GetBoolean(), c.GetProperty("reason").GetString());
    }

    [Theory]
    [MemberData(nameof(RegistrableCases))]
    public void Accepts_registrable_redirect_uris(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        RedirectUris.IsRegistrable(c.GetProperty("uri").GetString()!).Should().Be(c.GetProperty("valid").GetBoolean(), c.GetProperty("uri").GetString());
    }

    [Theory]
    [MemberData(nameof(MetadataDocumentCases))]
    public void Accepts_client_id_metadata_document_urls(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        ClientIdMetadataDocumentUrls.IsValid(c.GetProperty("url").GetString()!).Should().Be(c.GetProperty("valid").GetBoolean(), c.GetProperty("url").GetString());
    }

    [Fact]
    public void Shows_and_normalizes_device_user_codes()
    {
        var v = ConformanceVectors.Load(File).GetProperty("deviceUserCodes");
        DeviceUserCodes.Alphabet.Should().Be(v.GetProperty("alphabet").GetString());
        DeviceUserCodes.Length.Should().Be(v.GetProperty("length").GetInt32());
        foreach (var d in v.GetProperty("display").EnumerateArray())
            DeviceUserCodes.Display(d.GetProperty("code").GetString()!).Should().Be(d.GetProperty("shown").GetString());
        foreach (var n in v.GetProperty("normalize").EnumerateArray())
            DeviceUserCodes.Normalize(n.GetProperty("input").GetString()!).Should().Be(n.GetProperty("normalized").GetString());
        var code = DeviceUserCodes.Generate();
        code.Should().HaveLength(DeviceUserCodes.Length).And.Match(s => s.All(ch => DeviceUserCodes.Alphabet.Contains(ch)));
    }

    [Theory]
    [MemberData(nameof(ResourceMetadataCases))]
    public void Locates_protected_resource_metadata(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        MetadataUrls.ProtectedResource(c.GetProperty("resource").GetString()!).Should().Be(c.GetProperty("metadata").GetString());
    }

    [Theory]
    [MemberData(nameof(ServerMetadataCases))]
    public void Locates_authorization_server_metadata(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        MetadataUrls.AuthorizationServer(c.GetProperty("issuer").GetString()!).Should().Be(c.GetProperty("oauth").GetString());
        MetadataUrls.OpenIdConfiguration(c.GetProperty("issuer").GetString()!).Should().Be(c.GetProperty("openid").GetString());
    }
}
