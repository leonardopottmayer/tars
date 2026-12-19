using System.Formats.Asn1;
using System.Security.Cryptography;
using System.Text;
using System.Security.Cryptography.X509Certificates;
using Microsoft.IdentityModel.Tokens;

namespace Pottmayer.Tars.Security.Identity.ProofOfPossession;

/// <summary>
/// Client certificates for mutual TLS (RFC 8705): the <c>cnf</c> thumbprint of a bound token, the RFC 9440
/// <c>Client-Cert</c> header a reverse proxy forwards, and subject matching for <c>tls_client_auth</c>.
/// </summary>
public static class ClientCertificates
{
    /// <summary>The <c>Client-Cert</c> header of RFC 9440.</summary>
    public const string HeaderName = "Client-Cert";

    /// <summary>BASE64URL(SHA-256(DER)): the <c>x5t#S256</c> confirmation of a certificate-bound token.</summary>
    public static string Thumbprint(X509Certificate2 certificate)
        => Base64UrlEncoder.Encode(SHA256.HashData(certificate.RawData));

    /// <summary>
    /// The certificate in an RFC 9440 <c>Client-Cert</c> value (a structured-field byte sequence, <c>:base64:</c>),
    /// or <c>null</c> when the value is not one.
    /// </summary>
    public static X509Certificate2? FromHeader(string? value)
    {
        if (value is null || value.Length < 3 || value[0] != ':' || value[^1] != ':')
            return null;
        try { return X509CertificateLoader.LoadCertificate(Convert.FromBase64String(value[1..^1])); }
        catch (Exception e) when (e is FormatException or CryptographicException) { return null; }
    }

    /// <summary>
    /// Whether the certificate's subject is <paramref name="subjectDn"/>, an RFC 4514 string, compared attribute by
    /// attribute (values case-insensitively), so order, encoding, escaping and spacing don't matter. Attribute names
    /// are those of RFC 4514 (and SERIALNUMBER, E); any other attribute is named by its OID.
    /// </summary>
    public static bool SubjectMatches(X509Certificate2 certificate, string subjectDn)
    {
        var expected = Attributes(subjectDn);
        if (expected is null)
            return false;
        try { return Attributes(certificate.SubjectName).SequenceEqual(expected); }
        catch (Exception e) when (e is AsnContentException or ArgumentException) { return false; }
    }

    // RFC 4514, section 3, and two more names certificates carry.
    private static readonly Dictionary<string, string> AttributeOids = new(StringComparer.OrdinalIgnoreCase)
    {
        ["CN"] = "2.5.4.3", ["L"] = "2.5.4.7", ["ST"] = "2.5.4.8", ["O"] = "2.5.4.10", ["OU"] = "2.5.4.11", ["C"] = "2.5.4.6",
        ["STREET"] = "2.5.4.9", ["DC"] = "0.9.2342.19200300.100.1.25", ["UID"] = "0.9.2342.19200300.100.1.1",
        ["SERIALNUMBER"] = "2.5.4.5", ["E"] = "1.2.840.113549.1.9.1", ["EMAILADDRESS"] = "1.2.840.113549.1.9.1",
    };

    // Every attribute of every RDN, the several of a multi-valued one (CN=a+OU=b) included.
    private static List<string> Attributes(X500DistinguishedName name)
    {
        var attributes = new List<string>();
        foreach (var rdn in name.EnumerateRelativeDistinguishedNames())
        {
            var set = new AsnReader(rdn.RawData, AsnEncodingRules.DER).ReadSetOf();
            while (set.HasData)
            {
                var ava = set.ReadSequence();
                var oid = ava.ReadObjectIdentifier();
                attributes.Add(Attribute(oid, ava.ReadCharacterString((UniversalTagNumber)ava.PeekTag().TagValue)));
            }
        }
        return [.. attributes.Order(StringComparer.Ordinal)];
    }

    // The RFC 4514 string's attributes, or null when it names an attribute it can't: RDNs end at an unescaped ',' or
    // ';', the attributes of a multi-valued RDN at an unescaped '+', the type at the first '='. Escapes ("\,", "\\",
    // "\C3\A9") are undone.
    private static List<string>? Attributes(string dn)
    {
        var attributes = new List<string>();
        var type = new StringBuilder();
        List<byte>? value = null;
        var known = true;
        void End()
        {
            var name = type.ToString().Trim();
            if (name.Length > 0 && value is not null)
            {
                var oid = name.All(c => char.IsAsciiDigit(c) || c == '.') ? name : AttributeOids.GetValueOrDefault(name);
                known &= oid is not null;
                attributes.Add(Attribute(oid ?? name, Encoding.UTF8.GetString([.. value])));
            }
            type.Clear();
            value = null;
        }
        for (var i = 0; i < dn.Length; i++)
        {
            var c = dn[i];
            if (c == '\\' && i + 1 < dn.Length)
            {
                var hex = i + 2 < dn.Length && char.IsAsciiHexDigit(dn[i + 1]) && char.IsAsciiHexDigit(dn[i + 2]);
                byte[] bytes = hex ? [Convert.ToByte(dn.Substring(i + 1, 2), 16)] : Encoding.UTF8.GetBytes(dn[i + 1].ToString());
                i += hex ? 2 : 1;
                if (value is not null) value.AddRange(bytes);
                else type.Append(Encoding.UTF8.GetString(bytes));
            }
            else if (c == '=' && value is null) value = [];
            else if (c is '+' or ',' or ';') End();
            else if (value is not null) value.AddRange(Encoding.UTF8.GetBytes(char.IsSurrogate(c) && i + 1 < dn.Length ? dn.Substring(i++, 2) : c.ToString()));
            else type.Append(c);
        }
        End();
        return known ? [.. attributes.Order(StringComparer.Ordinal)] : null;
    }

    private static string Attribute(string oid, string value) => $"{oid}={value.Trim().ToUpperInvariant()}";
}
