using System.Security.Cryptography.X509Certificates;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

/// <summary>Validates <see cref="SamlOptions"/> at startup.</summary>
internal static class SamlOptionsValidation
{
    public static bool Validate(SamlOptions o)
        => Try(() => SamlCertificates.Signing(o).HasPrivateKey)
           && o.MetadataPath.StartsWith('/') && o.SsoPath.StartsWith('/')
           && SamlAlgorithms.Accepted.Contains(o.SignatureAlgorithm)
           && new[] { o.ResponseLifetime, o.ClockSkew, o.RequestLifetime }.All(t => t > TimeSpan.Zero)
           && o.ServiceProviders.All(Valid)
           && o.ServiceProviders.Select(s => s.EntityId).Distinct(StringComparer.Ordinal).Count() == o.ServiceProviders.Count;

    private static bool Valid(SamlServiceProviderOptions sp)
        => !string.IsNullOrWhiteSpace(sp.EntityId)
           && sp.AssertionConsumerServices.Count > 0
           && sp.AssertionConsumerServices.All(a => Uri.TryCreate(a.Url, UriKind.Absolute, out _))
           && sp.AssertionConsumerServices.Select(a => a.Index).Distinct().Count() == sp.AssertionConsumerServices.Count
           && sp.AssertionConsumerServices.Count(a => a.IsDefault) <= 1
           && SamlNameIdFormats.All.Contains(sp.NameIdFormat)
           && (sp.SigningCertificatePem is null ? !sp.RequireSignedRequests : Try(() => X509Certificate2.CreateFromPem(sp.SigningCertificatePem) is not null));

    private static bool Try(Func<bool> check)
    {
        try { return check(); }
        catch (Exception e) when (e is System.Security.Cryptography.CryptographicException or ArgumentException) { return false; }
    }
}
