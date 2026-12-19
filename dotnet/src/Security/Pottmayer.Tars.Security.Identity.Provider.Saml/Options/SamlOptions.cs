namespace Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

/// <summary>
/// The SAML identity provider of spec/saml.md, bound from <c>Tars:Security:IdentityProvider:Saml</c>. Its paths sit
/// under the issuer (<c>Tars:Security:Identity:Jwt:Issuer</c>); the defaults are the spec's.
/// </summary>
public sealed class SamlOptions
{
    public const string SectionName = "Tars:Security:IdentityProvider:Saml";

    public const string ValidationErrorMessage =
        "Invalid SamlOptions. SigningCertificatePem and SigningKeyPem must hold a certificate and its private key, the paths must start with '/', "
        + "lifetimes must be positive, and every service provider needs a unique EntityId, at least one absolute Assertion Consumer Service URL "
        + "with unique indexes and at most one default, a known NameIdFormat, and a SigningCertificatePem when it requires signed requests.";

    public string MetadataPath { get; set; } = "/saml/metadata";

    public string SsoPath { get; set; } = "/saml/sso";

    /// <summary>The SAML signing certificate (PEM), separate from the token keys: an RSA 2048-bit key, which every SP accepts.</summary>
    public string SigningCertificatePem { get; set; } = string.Empty;

    /// <summary>The signing certificate's private key (PEM). Kept in the application's secrets.</summary>
    public string SigningKeyPem { get; set; } = string.Empty;

    /// <summary><c>rsa-sha256</c> by default; <c>…#ecdsa-sha256</c> with an ECDSA certificate, for SPs that accept it.</summary>
    public string SignatureAlgorithm { get; set; } = SamlAlgorithms.RsaSha256;

    /// <summary>What the metadata says in <c>WantAuthnRequestsSigned</c>.</summary>
    public bool WantAuthnRequestsSigned { get; set; }

    /// <summary>How long a response's assertion is valid.</summary>
    public TimeSpan ResponseLifetime { get; set; } = TimeSpan.FromMinutes(5);

    /// <summary>How far back <c>NotBefore</c> goes, for the SP's clock.</summary>
    public TimeSpan ClockSkew { get; set; } = TimeSpan.FromMinutes(1);

    /// <summary>How far a request's <c>IssueInstant</c> may be from now; its <c>ID</c> is remembered that long.</summary>
    public TimeSpan RequestLifetime { get; set; } = TimeSpan.FromMinutes(3);

    public List<SamlServiceProviderOptions> ServiceProviders { get; set; } = [];
}

/// <summary>A service provider the application serves. There is no dynamic registration.</summary>
public sealed class SamlServiceProviderOptions
{
    public string EntityId { get; set; } = string.Empty;

    /// <summary>The name the login page shows.</summary>
    public string? DisplayName { get; set; }

    public List<SamlAssertionConsumerServiceOptions> AssertionConsumerServices { get; set; } = [];

    /// <summary><see cref="SamlNameIdFormats"/>; persistent by default.</summary>
    public string NameIdFormat { get; set; } = SamlNameIdFormats.Persistent;

    /// <summary>The claims sent as attributes, each under its own name or the one given (an Entra-style URI, for instance).</summary>
    public Dictionary<string, string> Attributes { get; set; } = [];

    public bool RequireSignedRequests { get; set; }

    /// <summary>The SP's signing certificate (PEM), to check its requests.</summary>
    public string? SigningCertificatePem { get; set; }

    /// <summary>Sign the <c>Response</c> too; the assertion is always signed.</summary>
    public bool SignResponse { get; set; }

    /// <summary>Allow IdP-initiated sign-in (<c>GET /saml/sso?sp=…</c>) to this SP.</summary>
    public bool AllowIdpInitiated { get; set; }
}

public sealed class SamlAssertionConsumerServiceOptions
{
    public string Url { get; set; } = string.Empty;

    public int Index { get; set; }

    public bool IsDefault { get; set; }
}

/// <summary>The signature algorithms spec/saml.md accepts. SHA-1 is not one.</summary>
public static class SamlAlgorithms
{
    public const string RsaSha256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
    public const string EcdsaSha256 = "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256";

    public static readonly IReadOnlyList<string> Accepted = [RsaSha256, EcdsaSha256];
}

public static class SamlNameIdFormats
{
    public const string Persistent = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent";
    public const string EmailAddress = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress";
    public const string Unspecified = "urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified";

    public static readonly IReadOnlyList<string> All = [Persistent, EmailAddress, Unspecified];
}
