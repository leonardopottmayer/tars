using System.Security.Cryptography.X509Certificates;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml;

/// <summary>The XML signature work behind the SAML identity provider: a SAML library sits behind it.</summary>
public interface ISamlEngine
{
    /// <summary>The identity provider's metadata, an <c>EntityDescriptor</c> with an <c>IDPSSODescriptor</c>.</summary>
    string CreateMetadata(SamlMetadata metadata, X509Certificate2 signingCertificate);

    /// <summary>Whether an HTTP-POST request carries a valid enveloped signature of its root by <paramref name="certificate"/>, with an accepted algorithm.</summary>
    bool VerifyPostSignature(string xml, X509Certificate2 certificate);

    /// <summary>The <c>Response</c> XML: the assertion signed, the response too when <see cref="SamlResponse.SignResponse"/>.</summary>
    string CreateResponse(SamlResponse response, X509Certificate2 signingCertificate, string signatureAlgorithm);
}

/// <summary>What the metadata says.</summary>
public sealed record SamlMetadata(string EntityId, string SsoUrl, bool WantAuthnRequestsSigned, IReadOnlyList<string> NameIdFormats);

/// <summary>A response: an assertion on success, none on an error.</summary>
public sealed record SamlResponse
{
    public required string Id { get; init; }
    public required string Issuer { get; init; }
    public required string Destination { get; init; }
    public string? InResponseTo { get; init; }
    public required DateTimeOffset IssueInstant { get; init; }

    /// <summary><see cref="SamlStatuses"/>: Success, Requester or Responder.</summary>
    public string Status { get; init; } = SamlStatuses.Success;

    /// <summary>The second-level status of an error (<see cref="SamlStatuses.NoPassive"/>, …).</summary>
    public string? SubStatus { get; init; }

    public SamlAssertion? Assertion { get; init; }

    public bool SignResponse { get; init; }
}

public sealed record SamlAssertion
{
    public required string Id { get; init; }
    public required string NameId { get; init; }
    public required string NameIdFormat { get; init; }
    public required string Audience { get; init; }
    public required DateTimeOffset NotBefore { get; init; }
    public required DateTimeOffset NotOnOrAfter { get; init; }
    public required DateTimeOffset AuthnInstant { get; init; }
    public required string SessionIndex { get; init; }
    public required string AuthnContextClassRef { get; init; }
    public IReadOnlyList<SamlAttribute> Attributes { get; init; } = [];
}

/// <summary>An attribute, <c>NameFormat</c> basic.</summary>
public sealed record SamlAttribute(string Name, IReadOnlyList<string> Values);

public static class SamlStatuses
{
    public const string Success = "urn:oasis:names:tc:SAML:2.0:status:Success";
    public const string Requester = "urn:oasis:names:tc:SAML:2.0:status:Requester";
    public const string Responder = "urn:oasis:names:tc:SAML:2.0:status:Responder";
    public const string AuthnFailed = "urn:oasis:names:tc:SAML:2.0:status:AuthnFailed";
    public const string NoPassive = "urn:oasis:names:tc:SAML:2.0:status:NoPassive";
    public const string InvalidNameIdPolicy = "urn:oasis:names:tc:SAML:2.0:status:InvalidNameIDPolicy";
    public const string RequestDenied = "urn:oasis:names:tc:SAML:2.0:status:RequestDenied";
}

public static class SamlAuthnContexts
{
    public const string PasswordProtectedTransport = "urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport";
    public const string Unspecified = "urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified";

    /// <summary>PasswordProtectedTransport when the login's <c>amr</c> is <c>pwd</c> alone, unspecified otherwise.</summary>
    public static string For(IReadOnlyList<string> amr) => amr is ["pwd"] ? PasswordProtectedTransport : Unspecified;
}
