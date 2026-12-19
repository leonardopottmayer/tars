using System.Security.Cryptography;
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
    /// attribute (values case-insensitively), so encoding and spacing differences don't matter.
    /// </summary>
    public static bool SubjectMatches(X509Certificate2 certificate, string subjectDn)
    {
        X500DistinguishedName expected;
        try { expected = new X500DistinguishedName(subjectDn); }
        catch (CryptographicException) { return false; }
        return Normalize(certificate.SubjectName).SequenceEqual(Normalize(expected));
    }

    private static IEnumerable<string> Normalize(X500DistinguishedName name)
        => name.EnumerateRelativeDistinguishedNames()
            .Select(rdn => $"{rdn.GetSingleElementType().Value}={rdn.GetSingleElementValue()?.Trim().ToUpperInvariant()}")
            .Order(StringComparer.Ordinal);
}
