using System.Security.Cryptography;
using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Security.Signatures.Algorithms;

/// <summary><c>rsa-pss-sha512</c> (RFC 9421, section 3.3.1): RSASSA-PSS with SHA-512, MGF1 SHA-512 and a 64-byte salt.</summary>
public sealed class RsaPssSha512SignatureAlgorithm : ISignatureAlgorithm
{
    public string Name => "rsa-pss-sha512";

    public byte[] Sign(ReadOnlySpan<byte> data, SignatureKey key)
    {
        using var rsa = RSA.Create();
        rsa.ImportFromPem(key.PrivateKeyPem ?? throw new InvalidOperationException($"The key '{key.Id}' has no private key."));
        // .NET's PSS uses a salt as long as the hash: 64 bytes for SHA-512, as the algorithm asks.
        return rsa.SignData(data.ToArray(), HashAlgorithmName.SHA512, RSASignaturePadding.Pss);
    }

    public bool Verify(ReadOnlySpan<byte> data, ReadOnlySpan<byte> signature, SignatureKey key)
    {
        using var rsa = RSA.Create();
        rsa.ImportFromPem(key.PublicKeyPem ?? key.PrivateKeyPem ?? throw new InvalidOperationException($"The key '{key.Id}' has no public key."));
        return rsa.VerifyData(data, signature, HashAlgorithmName.SHA512, RSASignaturePadding.Pss);
    }
}
