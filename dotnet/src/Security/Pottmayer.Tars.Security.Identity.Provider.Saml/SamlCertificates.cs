using System.Security.Cryptography.X509Certificates;
using Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml;

/// <summary>The certificates in <see cref="SamlOptions"/>.</summary>
public static class SamlCertificates
{
    /// <summary>The identity provider's signing certificate, with its key.</summary>
    public static X509Certificate2 Signing(SamlOptions options) => X509Certificate2.CreateFromPem(options.SigningCertificatePem, options.SigningKeyPem);

    /// <summary>The SP's signing certificate, or <c>null</c> when it has none.</summary>
    public static X509Certificate2? Of(SamlServiceProviderOptions sp)
        => sp.SigningCertificatePem is null ? null : X509Certificate2.CreateFromPem(sp.SigningCertificatePem);
}
