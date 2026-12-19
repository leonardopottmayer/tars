using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml;

/// <summary>An <c>AuthnRequest</c>'s fields (spec/saml.md, "The request").</summary>
public sealed record SamlAuthnRequest(
    string Id, string Issuer, string? Destination, string? AssertionConsumerServiceUrl, int? AssertionConsumerServiceIndex,
    bool ForceAuthn, bool IsPassive, string? NameIdFormat, DateTimeOffset IssueInstant);

/// <summary>Reading <c>AuthnRequest</c>s off the HTTP-Redirect and HTTP-POST bindings.</summary>
public static class SamlRequests
{
    private const string Protocol = "urn:oasis:names:tc:SAML:2.0:protocol";
    private const string Assertion = "urn:oasis:names:tc:SAML:2.0:assertion";

    // Far above any real AuthnRequest; stops a deflate bomb.
    private const int MaxXmlBytes = 64 * 1024;

    /// <summary>The XML of an HTTP-Redirect <c>SAMLRequest</c> (already URL-decoded): base64, then raw DEFLATE.</summary>
    /// <exception cref="FormatException">Not base64, not DEFLATE, or too large.</exception>
    public static string Inflate(string samlRequest)
    {
        try
        {
            using var deflate = new DeflateStream(new MemoryStream(Convert.FromBase64String(samlRequest)), CompressionMode.Decompress);
            var buffer = new byte[MaxXmlBytes + 1];
            var total = 0;
            int read;
            while (total < buffer.Length && (read = deflate.Read(buffer, total, buffer.Length - total)) > 0)
                total += read;
            if (total > MaxXmlBytes)
                throw new FormatException("The request is too large.");
            return Encoding.UTF8.GetString(buffer, 0, total);
        }
        catch (InvalidDataException e) { throw new FormatException("The request is not DEFLATE.", e); }
    }

    /// <summary>The XML of an HTTP-POST <c>SAMLRequest</c>: base64.</summary>
    /// <exception cref="FormatException">Not base64, or too large.</exception>
    public static string Decode(string samlRequest)
    {
        var bytes = Convert.FromBase64String(samlRequest);
        return bytes.Length > MaxXmlBytes ? throw new FormatException("The request is too large.") : Encoding.UTF8.GetString(bytes);
    }

    /// <summary>The request's fields.</summary>
    /// <exception cref="FormatException">Not an <c>AuthnRequest</c>, or without an <c>ID</c>, an <c>Issuer</c> or an <c>IssueInstant</c>.</exception>
    public static SamlAuthnRequest Parse(string xml)
    {
        XElement root;
        try { root = XElement.Parse(xml); }
        catch (XmlException e) { throw new FormatException("The request is not XML.", e); }
        if (root.Name != XName.Get("AuthnRequest", Protocol) || (string?)root.Attribute("Version") != "2.0")
            throw new FormatException("Not a SAML 2.0 AuthnRequest.");

        var index = (string?)root.Attribute("AssertionConsumerServiceIndex");
        var instant = (string?)root.Attribute("IssueInstant");
        return new SamlAuthnRequest(
            (string?)root.Attribute("ID") ?? throw new FormatException("The request has no ID."),
            root.Element(XName.Get("Issuer", Assertion))?.Value.Trim() ?? throw new FormatException("The request has no Issuer."),
            (string?)root.Attribute("Destination"),
            (string?)root.Attribute("AssertionConsumerServiceURL"),
            index is null ? null : int.Parse(index, NumberStyles.None, CultureInfo.InvariantCulture),
            Flag(root, "ForceAuthn"),
            Flag(root, "IsPassive"),
            (string?)root.Element(XName.Get("NameIDPolicy", Protocol))?.Attribute("Format"),
            instant is null ? throw new FormatException("The request has no IssueInstant.") : DateTimeOffset.Parse(instant, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal));
    }

    /// <summary>
    /// Checks an HTTP-Redirect signature (Bindings, section 3.4.4.1): over <c>SAMLRequest=…&amp;RelayState=…&amp;SigAlg=…</c>
    /// with the values exactly as encoded in <paramref name="rawQuery"/> (without its leading <c>?</c>), in that order.
    /// </summary>
    public static bool VerifyRedirectSignature(string rawQuery, X509Certificate2 certificate)
    {
        var raw = rawQuery.TrimStart('?').Split('&')
            .Select(p => p.Split('=', 2))
            .GroupBy(p => p[0], StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Count() == 1 && g.First().Length == 2 ? g.First()[1] : null, StringComparer.Ordinal);
        if (raw.GetValueOrDefault("SAMLRequest") is not { } request || raw.GetValueOrDefault("SigAlg") is not { } sigAlg
            || raw.GetValueOrDefault("Signature") is not { } signature)
            return false;

        var algorithm = Uri.UnescapeDataString(sigAlg);
        var signed = $"SAMLRequest={request}{(raw.GetValueOrDefault("RelayState") is { } relay ? $"&RelayState={relay}" : "")}&SigAlg={sigAlg}";
        byte[] signatureBytes;
        try { signatureBytes = Convert.FromBase64String(Uri.UnescapeDataString(signature)); }
        catch (FormatException) { return false; }

        var data = Encoding.UTF8.GetBytes(signed);
        return algorithm switch
        {
            SamlAlgorithms.RsaSha256 => certificate.GetRSAPublicKey()?.VerifyData(data, signatureBytes, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1) == true,
            SamlAlgorithms.EcdsaSha256 => certificate.GetECDsaPublicKey()?.VerifyData(data, signatureBytes, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence) == true,
            _ => false,
        };
    }

    private static bool Flag(XElement element, string name)
        => (string?)element.Attribute(name) is { } value && (value == "true" || value == "1");
}
