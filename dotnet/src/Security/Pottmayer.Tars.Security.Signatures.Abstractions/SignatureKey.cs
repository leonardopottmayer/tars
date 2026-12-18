namespace Pottmayer.Tars.Security.Signatures.Abstractions;

/// <summary>
/// A key a signature is made or checked with. An HMAC key has a <see cref="Secret"/>; an asymmetric key has a PEM
/// private key to sign and a PEM public key to verify (either is enough for that side).
/// </summary>
/// <param name="Id">The key id: <c>keyid</c> in RFC 9421.</param>
/// <param name="Algorithm">The algorithm the key is for, by its IANA name (<c>ed25519</c>, <c>hmac-sha256</c>...).</param>
public sealed record SignatureKey(string Id, string Algorithm)
{
    /// <summary>The shared secret of a symmetric algorithm.</summary>
    public byte[]? Secret { get; init; }

    /// <summary>The private key as PEM (PKCS#8, or the algorithm's own format such as SEC1 for ECDSA).</summary>
    public string? PrivateKeyPem { get; init; }

    /// <summary>The public key as PEM (SubjectPublicKeyInfo).</summary>
    public string? PublicKeyPem { get; init; }
}
