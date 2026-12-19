using System.Security.Claims;
using System.Security.Cryptography.X509Certificates;
using System.Security.Cryptography.Xml;
using System.Xml;
using ITfoxtec.Identity.Saml2;
using ITfoxtec.Identity.Saml2.Schemas;
using ITfoxtec.Identity.Saml2.Schemas.Metadata;
using Microsoft.IdentityModel.Tokens.Saml2;
using Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml.ITfoxtec;

/// <summary>
/// <see cref="ISamlEngine"/> on ITfoxtec.Identity.Saml2. ITfoxtec takes its times from the clock and its ids as GUIDs,
/// and writes a second-level status alone; the engine sets the times and ids it is given and nests the status, as
/// spec/saml.md says.
/// </summary>
public sealed class ITfoxtecSamlEngine : ISamlEngine
{
    private const string Protocol = "urn:oasis:names:tc:SAML:2.0:protocol";
    private static readonly Uri Basic = new("urn:oasis:names:tc:SAML:2.0:attrname-format:basic");

    public string CreateMetadata(SamlMetadata metadata, X509Certificate2 signingCertificate)
    {
        var descriptor = new EntityDescriptor(new Saml2Configuration { Issuer = metadata.EntityId })
        {
            IdPSsoDescriptor = new IdPSsoDescriptor
            {
                WantAuthnRequestsSigned = metadata.WantAuthnRequestsSigned,
                SigningCertificates = [signingCertificate],
                NameIDFormats = metadata.NameIdFormats.Select(f => new Uri(f)).ToList(),
                SingleSignOnServices =
                [
                    new SingleSignOnService { Binding = ProtocolBindings.HttpRedirect, Location = new Uri(metadata.SsoUrl) },
                    new SingleSignOnService { Binding = ProtocolBindings.HttpPost, Location = new Uri(metadata.SsoUrl) },
                ],
            },
        };
        return new Saml2Metadata(descriptor).CreateMetadata().ToXml();
    }

    public bool VerifyPostSignature(string xml, X509Certificate2 certificate)
    {
        var document = new XmlDocument { PreserveWhitespace = true, XmlResolver = null };
        try { document.LoadXml(xml); }
        catch (XmlException) { return false; }

        var root = document.DocumentElement!;
        var signatures = root.GetElementsByTagName("Signature", SignedXml.XmlDsigNamespaceUrl);
        // One signature, a child of the root, over the root: anything else is a wrapping attempt.
        if (signatures.Count != 1 || signatures[0]!.ParentNode != root)
            return false;

        var signed = new SignedXml(document);
        signed.LoadXml((XmlElement)signatures[0]!);
        return SamlAlgorithms.Accepted.Contains(signed.SignatureMethod)
               && signed.SignedInfo!.References.Count == 1
               && ((Reference)signed.SignedInfo.References[0]!).Uri == "#" + root.GetAttribute("ID")
               && signed.CheckSignature(certificate, verifySignatureOnly: true);
    }

    public string CreateResponse(SamlResponse response, X509Certificate2 signingCertificate, string signatureAlgorithm)
    {
        var config = new Saml2Configuration
        {
            Issuer = response.Issuer,
            SigningCertificate = signingCertificate,
            SignatureAlgorithm = signatureAlgorithm,
            AuthnResponseSignType = response.SignResponse ? Saml2AuthnResponseSignTypes.SignAssertionAndResponse : Saml2AuthnResponseSignTypes.SignAssertion,
        };
        var saml = new NestedStatusResponse(config, response.SubStatus)
        {
            Id = new Saml2Id(response.Id),
            IssueInstant = response.IssueInstant,
            Destination = new Uri(response.Destination),
            InResponseTo = response.InResponseTo is null ? null : new Saml2Id(response.InResponseTo),
            Status = Status(response.Status),
        };

        if (response.Assertion is { } a)
        {
            saml.NameId = new Saml2NameIdentifier(a.NameId, new Uri(a.NameIdFormat));
            saml.SessionIndex = a.SessionIndex;
            saml.ClaimsIdentity = new ClaimsIdentity(a.Attributes.SelectMany(x => x.Values.Select(v => new Claim(x.Name, v))));
            var assertion = saml.CreateSecurityToken(a.Audience, authnContext: new Uri(a.AuthnContextClassRef)).Assertion;

            assertion.Id = new Saml2Id(a.Id);
            assertion.IssueInstant = response.IssueInstant.UtcDateTime;
            assertion.Conditions.NotBefore = a.NotBefore.UtcDateTime;
            assertion.Conditions.NotOnOrAfter = a.NotOnOrAfter.UtcDateTime;
            foreach (var confirmation in assertion.Subject.SubjectConfirmations)
                confirmation.SubjectConfirmationData.NotOnOrAfter = a.NotOnOrAfter.UtcDateTime;
            // An SP with no attributes gets no AttributeStatement: an empty one is invalid.
            foreach (var empty in assertion.Statements.OfType<Saml2AttributeStatement>().Where(x => x.Attributes.Count == 0).ToList())
                assertion.Statements.Remove(empty);
            foreach (var statement in assertion.Statements)
            {
                if (statement is Saml2AuthenticationStatement authn)
                    authn.AuthenticationInstant = a.AuthnInstant.UtcDateTime;
                else if (statement is Saml2AttributeStatement attributes)
                    foreach (var attribute in attributes.Attributes)
                        attribute.NameFormat = Basic;
            }
        }

        var binding = new Saml2PostBinding();
        binding.Bind(saml);
        return binding.XmlDocument.OuterXml;
    }

    private static Saml2StatusCodes Status(string status) => status switch
    {
        SamlStatuses.Success => Saml2StatusCodes.Success,
        SamlStatuses.Requester => Saml2StatusCodes.Requester,
        _ => Saml2StatusCodes.Responder,
    };

    /// <summary>Writes the second-level status inside the top-level one (SAML Core, section 3.2.2.2).</summary>
    private sealed class NestedStatusResponse(Saml2Configuration config, string? subStatus) : Saml2AuthnResponse(config)
    {
        public override XmlDocument ToXml()
        {
            var document = base.ToXml();
            if (subStatus is not null && document.GetElementsByTagName("StatusCode", Protocol)[0] is XmlElement code)
            {
                var nested = document.CreateElement(code.Prefix, "StatusCode", Protocol);
                nested.SetAttribute("Value", subStatus);
                code.AppendChild(nested);
            }
            return document;
        }
    }
}
