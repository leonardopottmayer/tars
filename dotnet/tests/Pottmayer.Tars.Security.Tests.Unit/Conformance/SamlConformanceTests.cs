using System.Security.Cryptography.X509Certificates;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Pottmayer.Tars.Security.Identity.Provider.Saml;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>spec/conformance/saml.json: HTTP-Redirect requests and their signatures.</summary>
public class SamlConformanceTests
{
    private const string File = "saml.json";

    public static TheoryData<string> RequestCases => ConformanceVectors.Cases(File, "requests");
    public static TheoryData<string> SignatureCases => ConformanceVectors.Cases(File, "signatures");

    [Theory]
    [MemberData(nameof(RequestCases))]
    public void Decodes_redirect_requests(string json)
    {
        var c = JsonNode.Parse(json)!;
        var xml = SamlRequests.Inflate(c["SAMLRequest"]!.GetValue<string>());
        xml.Should().Be(c["xml"]!.GetValue<string>());

        var request = SamlRequests.Parse(xml);
        var f = c["fields"]!;
        request.Should().BeEquivalentTo(new
        {
            Id = f["id"]!.GetValue<string>(),
            Issuer = f["issuer"]!.GetValue<string>(),
            Destination = f["destination"]?.GetValue<string>(),
            AssertionConsumerServiceUrl = f["assertionConsumerServiceUrl"]?.GetValue<string>(),
            AssertionConsumerServiceIndex = f["assertionConsumerServiceIndex"]?.GetValue<int>(),
            ForceAuthn = f["forceAuthn"]!.GetValue<bool>(),
            IsPassive = f["isPassive"]!.GetValue<bool>(),
            NameIdFormat = f["nameIdFormat"]?.GetValue<string>(),
        }, c["reason"]!.GetValue<string>());
    }

    [Theory]
    [MemberData(nameof(SignatureCases))]
    public void Checks_redirect_signatures(string json)
    {
        var c = JsonNode.Parse(json)!;
        var certificate = X509Certificate2.CreateFromPem(ConformanceVectors.Load(File).GetProperty("spCertificate").GetString());
        SamlRequests.VerifyRedirectSignature(c["query"]!.GetValue<string>(), certificate)
            .Should().Be(c["fails"]?.GetValue<bool>() != true, c["reason"]!.GetValue<string>());
    }
}
