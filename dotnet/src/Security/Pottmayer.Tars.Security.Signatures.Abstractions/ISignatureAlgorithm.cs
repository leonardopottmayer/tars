namespace Pottmayer.Tars.Security.Signatures.Abstractions;

/// <summary>
/// One signature algorithm. Tars registers <c>hmac-sha256</c>, <c>ecdsa-p256-sha256</c> and <c>rsa-pss-sha512</c>
/// over .NET, and <c>ed25519</c> through an adapter; an application adds another (the rest of the IANA registry, a
/// post-quantum one) by registering its own implementation.
/// </summary>
public interface ISignatureAlgorithm
{
    /// <summary>The algorithm's name in the IANA HTTP Signature Algorithms registry (spec/webhooks.md).</summary>
    string Name { get; }

    /// <summary>Signs <paramref name="data"/> with <paramref name="key"/>.</summary>
    byte[] Sign(ReadOnlySpan<byte> data, SignatureKey key);

    /// <summary>Whether <paramref name="signature"/> is a signature of <paramref name="data"/> by <paramref name="key"/>.</summary>
    bool Verify(ReadOnlySpan<byte> data, ReadOnlySpan<byte> signature, SignatureKey key);
}
