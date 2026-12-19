using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Cryptography.Xml;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml;
using AwesomeAssertions;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Security.Identity.Provider.Saml.AspNetCore.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.Saml.ITfoxtec.DI;
using Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

namespace Pottmayer.Tars.Security.Tests.Unit.IdentityProvider;

/// <summary>SAML single sign-on through the provider, as an SP sees it: requests in, signed responses posted back.</summary>
public sealed class SamlSsoTests : IAsyncDisposable
{
    private const string Sp = "https://sp.example/saml";
    private const string Acs = "https://sp.example/saml/acs";
    private const string SignedSp = "https://signed.example/saml";
    private const string SignedAcs = "https://signed.example/acs";
    private const string Sso = "https://id.example/saml/sso";
    private const string SamlP = "urn:oasis:names:tc:SAML:2.0:protocol";
    private const string SamlA = "urn:oasis:names:tc:SAML:2.0:assertion";

    private readonly RSA _idpKey = RSA.Create(2048);
    private readonly RSA _spKey = RSA.Create(2048);
    private readonly X509Certificate2 _idpCertificate;
    private readonly X509Certificate2 _spCertificate;
    private ProviderHost _host = default!;

    public SamlSsoTests()
    {
        _idpCertificate = SelfSigned(_idpKey, "id.example");
        _spCertificate = SelfSigned(_spKey, "signed.example");
    }

    public async ValueTask DisposeAsync()
    {
        await _host.DisposeAsync();
        _idpKey.Dispose();
        _spKey.Dispose();
    }

    private async Task StartAsync() => _host = await ProviderHost.StartAsync(
        services: s =>
        {
            s.AddOptions<SamlOptions>().Configure(o =>
            {
                o.SigningCertificatePem = _idpCertificate.ExportCertificatePem();
                o.SigningKeyPem = _idpKey.ExportPkcs8PrivateKeyPem();
                o.ServiceProviders =
                [
                    new SamlServiceProviderOptions
                    {
                        EntityId = Sp,
                        DisplayName = "Wiki",
                        AssertionConsumerServices = [new() { Url = Acs, Index = 1, IsDefault = true }],
                        Attributes = new() { ["email"] = "", ["name"] = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name" },
                        AllowIdpInitiated = true,
                    },
                    new SamlServiceProviderOptions
                    {
                        EntityId = SignedSp,
                        AssertionConsumerServices = [new() { Url = SignedAcs }],
                        NameIdFormat = SamlNameIdFormats.EmailAddress,
                        RequireSignedRequests = true,
                        SigningCertificatePem = _spCertificate.ExportCertificatePem(),
                        SignResponse = true,
                    },
                ];
            });
            s.AddTarsSamlITfoxtecEngine();
        },
        endpoints: app => app.MapTarsSamlEndpoints());

    [Fact]
    public async Task Metadata_describes_the_identity_provider()
    {
        await StartAsync();
        var response = await _host.Client.GetAsync("/saml/metadata", TestContext.Current.CancellationToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.MediaType.Should().Be(SamlEndpoints.MetadataContentType);
        var xml = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        xml.Should().Contain("entityID=\"https://id.example/saml/metadata\"").And.Contain($"Location=\"{Sso}\"")
            .And.Contain(Convert.ToBase64String(_idpCertificate.RawData)).And.Contain(SamlNameIdFormats.Persistent);
    }

    [Fact]
    public async Task An_sp_initiated_sign_in_goes_through_the_login_page_then_single_sign_on()
    {
        await StartAsync();
        var first = RedirectRequest(Request(Sp, acs: Acs), "back/to?x=1");
        var login = await _host.BrowseAsync(first);
        login.StatusCode.Should().Be(HttpStatusCode.Redirect, await login.Content.ReadAsStringAsync());
        login.Headers.Location!.GetLeftPart(UriPartial.Path).Should().Be("https://app.example/login");
        var interaction = QueryHelpers.ParseQuery(login.Headers.Location.Query)["interaction"].ToString();

        var described = await (await _host.BrowseAsync($"/connect/interactions/{interaction}")).Content.ReadFromJsonAsync<JsonElement>();
        described.GetProperty("client").GetProperty("client_id").GetString().Should().Be(Sp);
        described.GetProperty("client").GetProperty("client_name").GetString().Should().Be("Wiki");

        var resume = await LoginAsync(interaction, "ana");
        resume.Should().Be($"{Sso}?interaction={interaction}");
        var (action, relay, xml) = await PostedAsync(await _host.BrowseAsync(new Uri(resume).PathAndQuery));
        action.Should().Be(Acs);
        relay.Should().Be("back/to?x=1");

        var response = Load(xml);
        response.DocumentElement!.GetAttribute("Destination").Should().Be(Acs);
        response.DocumentElement.GetAttribute("InResponseTo").Should().Be(IdOf(first));
        Status(response).Should().Equal("urn:oasis:names:tc:SAML:2.0:status:Success");
        var assertion = (XmlElement)response.GetElementsByTagName("Assertion", SamlA)[0]!;
        assertion.GetAttribute("ID").Should().MatchRegex("^_[0-9a-f]{32}$");
        Text(response, "Issuer").Should().Be("https://id.example/saml/metadata");
        Text(response, "NameID").Should().Be("ana");
        ((XmlElement)response.GetElementsByTagName("NameID", SamlA)[0]!).GetAttribute("Format").Should().Be(SamlNameIdFormats.Persistent);
        Text(response, "Audience").Should().Be(Sp);
        Text(response, "AuthnContextClassRef").Should().Be("urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport");
        var attributes = response.GetElementsByTagName("Attribute", SamlA).Cast<XmlElement>().ToDictionary(a => a.GetAttribute("Name"), a => (a.GetAttribute("NameFormat"), a.InnerText));
        attributes.Should().BeEquivalentTo(new Dictionary<string, (string, string)>
        {
            ["email"] = ("urn:oasis:names:tc:SAML:2.0:attrname-format:basic", "ana@example.com"),
            ["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name"] = ("urn:oasis:names:tc:SAML:2.0:attrname-format:basic", "ana"),
        });
        var confirmation = (XmlElement)response.GetElementsByTagName("SubjectConfirmationData", SamlA)[0]!;
        confirmation.GetAttribute("Recipient").Should().Be(Acs);
        confirmation.GetAttribute("InResponseTo").Should().Be(IdOf(first));
        var conditions = (XmlElement)response.GetElementsByTagName("Conditions", SamlA)[0]!;
        (DateTimeOffset.Parse(conditions.GetAttribute("NotOnOrAfter")) - DateTimeOffset.Parse(conditions.GetAttribute("NotBefore"))).Should().Be(TimeSpan.FromMinutes(6));
        Signed(assertion).Should().BeTrue("the assertion is always signed");
        Signed(response.DocumentElement).Should().BeFalse("this SP doesn't ask for a signed response");

        // The provider's session: a second request is answered at once.
        var again = await _host.BrowseAsync(RedirectRequest(Request(Sp), null));
        Status(Load((await PostedAsync(again)).Xml)).Should().Equal("urn:oasis:names:tc:SAML:2.0:status:Success");

        // A request works once.
        (await _host.BrowseAsync(first)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Errors_after_the_request_is_accepted_are_posted_back()
    {
        await StartAsync();
        var passive = await _host.BrowseAsync(RedirectRequest(Request(Sp, extra: "IsPassive=\"true\""), null));
        Status(Load((await PostedAsync(passive)).Xml)).Should().Equal("urn:oasis:names:tc:SAML:2.0:status:Responder", "urn:oasis:names:tc:SAML:2.0:status:NoPassive");

        var policy = await _host.BrowseAsync(RedirectRequest(Request(Sp, nameIdFormat: SamlNameIdFormats.EmailAddress), null));
        Status(Load((await PostedAsync(policy)).Xml)).Should().Equal("urn:oasis:names:tc:SAML:2.0:status:Requester", "urn:oasis:names:tc:SAML:2.0:status:InvalidNameIDPolicy");

        var login = await _host.BrowseAsync(RedirectRequest(Request(Sp), null));
        var interaction = QueryHelpers.ParseQuery(login.Headers.Location!.Query)["interaction"].ToString();
        var abort = await _host.BrowseAsync(new HttpRequestMessage(HttpMethod.Post, $"/connect/interactions/{interaction}/abort"));
        var resume = (await abort.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("redirectTo").GetString()!;
        Status(Load((await PostedAsync(await _host.BrowseAsync(new Uri(resume).PathAndQuery))).Xml))
            .Should().Equal("urn:oasis:names:tc:SAML:2.0:status:Responder", "urn:oasis:names:tc:SAML:2.0:status:AuthnFailed");

        var blocked = await _host.BrowseAsync(RedirectRequest(Request(Sp), null));
        var blockedInteraction = QueryHelpers.ParseQuery(blocked.Headers.Location!.Query)["interaction"].ToString();
        var denied = await LoginAsync(blockedInteraction, "blocked");
        Status(Load((await PostedAsync(await _host.BrowseAsync(new Uri(denied).PathAndQuery))).Xml))
            .Should().Equal("urn:oasis:names:tc:SAML:2.0:status:Responder", "urn:oasis:names:tc:SAML:2.0:status:RequestDenied");
    }

    [Fact]
    public async Task Requests_that_fail_a_check_get_an_error_page_and_nothing_is_posted()
    {
        await StartAsync();
        (await _host.BrowseAsync(RedirectRequest(Request(Sp, acs: "https://evil.example/acs"), null))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await _host.BrowseAsync(RedirectRequest(Request("https://unknown.example"), null))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await _host.BrowseAsync(RedirectRequest(Request(Sp, destination: "https://other.example/sso"), null))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await _host.BrowseAsync(RedirectRequest(Request(Sp, issueInstant: DateTimeOffset.UtcNow.AddMinutes(-10)), null))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await _host.BrowseAsync(RedirectRequest(Request(SignedSp), null))).StatusCode.Should().Be(HttpStatusCode.BadRequest, "this SP's requests must be signed");
        (await _host.BrowseAsync($"/saml/sso?sp={Uri.EscapeDataString(SignedSp)}")).StatusCode.Should().Be(HttpStatusCode.BadRequest, "IdP-initiated sign-in is off for it");
    }

    [Fact]
    public async Task A_signed_post_request_comes_back_as_a_get_and_gets_a_signed_response()
    {
        await StartAsync();
        var xml = Request(SignedSp, nameIdFormat: SamlNameIdFormats.EmailAddress);
        var form = new FormUrlEncodedContent(new Dictionary<string, string> { ["SAMLRequest"] = Convert.ToBase64String(Encoding.UTF8.GetBytes(Sign(xml))), ["RelayState"] = "r" });
        var accepted = await _host.BrowseAsync(new HttpRequestMessage(HttpMethod.Post, "/saml/sso") { Content = form });
        accepted.StatusCode.Should().Be(HttpStatusCode.Redirect, await accepted.Content.ReadAsStringAsync());
        accepted.Headers.Location!.ToString().Should().StartWith($"{Sso}?request=");

        var login = await _host.BrowseAsync(accepted.Headers.Location.PathAndQuery);
        var interaction = QueryHelpers.ParseQuery(login.Headers.Location!.Query)["interaction"].ToString();
        var (action, relay, responseXml) = await PostedAsync(await _host.BrowseAsync(new Uri(await LoginAsync(interaction, "bob")).PathAndQuery));
        action.Should().Be(SignedAcs);
        relay.Should().Be("r");
        var response = Load(responseXml);
        Text(response, "NameID").Should().Be("bob@example.com");
        Signed(response.DocumentElement!).Should().BeTrue();
        Signed((XmlElement)response.GetElementsByTagName("Assertion", SamlA)[0]!).Should().BeTrue();

        var tampered = new FormUrlEncodedContent(new Dictionary<string, string> { ["SAMLRequest"] = Convert.ToBase64String(Encoding.UTF8.GetBytes(Sign(Request(SignedSp, acs: SignedAcs)).Replace("AssertionConsumerServiceURL=\"https://signed", "AssertionConsumerServiceURL=\"https://evil"))) });
        (await _host.BrowseAsync(new HttpRequestMessage(HttpMethod.Post, "/saml/sso") { Content = tampered })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task An_idp_initiated_sign_in_posts_an_unsolicited_response()
    {
        await StartAsync();
        var login = await _host.BrowseAsync($"/saml/sso?sp={Uri.EscapeDataString(Sp)}&RelayState=home");
        var interaction = QueryHelpers.ParseQuery(login.Headers.Location!.Query)["interaction"].ToString();
        var (action, relay, xml) = await PostedAsync(await _host.BrowseAsync(new Uri(await LoginAsync(interaction, "ana")).PathAndQuery));
        action.Should().Be(Acs);
        relay.Should().Be("home");
        Load(xml).DocumentElement!.HasAttribute("InResponseTo").Should().BeFalse();
    }

    private async Task<string> LoginAsync(string interaction, string user)
    {
        var response = await _host.BrowseAsync(new HttpRequestMessage(HttpMethod.Post, $"/connect/interactions/{interaction}/login") { Content = JsonContent.Create(new { }) }, user);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("redirectTo").GetString()!;
    }

    private static async Task<(string Action, string? RelayState, string Xml)> PostedAsync(HttpResponseMessage response)
    {
        var html = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(HttpStatusCode.OK, html);
        string? Field(string name) => Regex.Match(html, $"name=\"{name}\" value=\"([^\"]*)\"") is { Success: true } m ? WebUtility.HtmlDecode(m.Groups[1].Value) : null;
        var action = WebUtility.HtmlDecode(Regex.Match(html, "action=\"([^\"]*)\"").Groups[1].Value);
        return (action, Field("RelayState"), Encoding.UTF8.GetString(Convert.FromBase64String(Field("SAMLResponse")!)));
    }

    private static string Request(string issuer, string? acs = null, string? nameIdFormat = SamlNameIdFormats.Persistent, string destination = Sso, DateTimeOffset? issueInstant = null, string extra = "")
        => $"<samlp:AuthnRequest xmlns:samlp=\"{SamlP}\" xmlns:saml=\"{SamlA}\" ID=\"_{Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16))}\" Version=\"2.0\" "
           + $"IssueInstant=\"{(issueInstant ?? DateTimeOffset.UtcNow).UtcDateTime:yyyy-MM-ddTHH:mm:ssZ}\" Destination=\"{destination}\" {(acs is null ? "" : $"AssertionConsumerServiceURL=\"{acs}\" ")}{extra}>"
           + $"<saml:Issuer>{issuer}</saml:Issuer>{(nameIdFormat is null ? "" : $"<samlp:NameIDPolicy Format=\"{nameIdFormat}\"/>")}</samlp:AuthnRequest>";

    private static string RedirectRequest(string xml, string? relayState)
    {
        using var buffer = new MemoryStream();
        using (var deflate = new DeflateStream(buffer, CompressionLevel.Optimal, leaveOpen: true))
            deflate.Write(Encoding.UTF8.GetBytes(xml));
        var url = $"/saml/sso?SAMLRequest={Uri.EscapeDataString(Convert.ToBase64String(buffer.ToArray()))}";
        return relayState is null ? url : $"{url}&RelayState={Uri.EscapeDataString(relayState)}";
    }

    private static string IdOf(string redirectUrl)
    {
        var samlRequest = QueryHelpers.ParseQuery(new Uri("https://x" + redirectUrl).Query)["SAMLRequest"].ToString();
        using var inflate = new DeflateStream(new MemoryStream(Convert.FromBase64String(samlRequest)), CompressionMode.Decompress);
        return Regex.Match(new StreamReader(inflate).ReadToEnd(), "ID=\"([^\"]+)\"").Groups[1].Value;
    }

    private string Sign(string xml)
    {
        var document = new XmlDocument { PreserveWhitespace = true };
        document.LoadXml(xml);
        var signed = new SignedXml(document) { SigningKey = _spKey };
        signed.SignedInfo!.SignatureMethod = SignedXml.XmlDsigRSASHA256Url;
        signed.SignedInfo.CanonicalizationMethod = SignedXml.XmlDsigExcC14NTransformUrl;
        var reference = new Reference("#" + document.DocumentElement!.GetAttribute("ID")) { DigestMethod = SignedXml.XmlDsigSHA256Url };
        reference.AddTransform(new XmlDsigEnvelopedSignatureTransform());
        reference.AddTransform(new XmlDsigExcC14NTransform());
        signed.AddReference(reference);
        signed.ComputeSignature();
        document.DocumentElement.InsertAfter(document.ImportNode(signed.GetXml(), true), document.DocumentElement.FirstChild);
        return document.OuterXml;
    }

    private bool Signed(XmlElement element)
    {
        var signature = element.ChildNodes.OfType<XmlElement>().FirstOrDefault(e => e.LocalName == "Signature" && e.NamespaceURI == SignedXml.XmlDsigNamespaceUrl);
        if (signature is null)
            return false;
        var signed = new SignedXml(element.OwnerDocument);
        signed.LoadXml(signature);
        return ((Reference)signed.SignedInfo!.References[0]!).Uri == "#" + element.GetAttribute("ID") && signed.CheckSignature(_idpCertificate, true);
    }

    private static XmlDocument Load(string xml)
    {
        var document = new XmlDocument { PreserveWhitespace = true };
        document.LoadXml(xml);
        return document;
    }

    private static string[] Status(XmlDocument response)
        => response.GetElementsByTagName("StatusCode", SamlP).Cast<XmlElement>().Select(e => e.GetAttribute("Value")).ToArray();

    private static string Text(XmlDocument document, string name) => document.GetElementsByTagName(name, SamlA)[0]!.InnerText;

    private static X509Certificate2 SelfSigned(RSA key, string name)
        => new CertificateRequest($"CN={name}", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1).CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(1));
}
