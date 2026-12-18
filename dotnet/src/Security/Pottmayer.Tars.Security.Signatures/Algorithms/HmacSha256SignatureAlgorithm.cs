using System.Security.Cryptography;
using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Security.Signatures.Algorithms;

/// <summary><c>hmac-sha256</c> (RFC 9421, section 3.3.3): HMAC-SHA256 with the key's secret, compared in constant time.</summary>
public sealed class HmacSha256SignatureAlgorithm : ISignatureAlgorithm
{
    public string Name => "hmac-sha256";

    public byte[] Sign(ReadOnlySpan<byte> data, SignatureKey key)
        => HMACSHA256.HashData(key.Secret ?? throw new InvalidOperationException($"The key '{key.Id}' has no secret."), data);

    public bool Verify(ReadOnlySpan<byte> data, ReadOnlySpan<byte> signature, SignatureKey key)
        => CryptographicOperations.FixedTimeEquals(Sign(data, key), signature);
}
