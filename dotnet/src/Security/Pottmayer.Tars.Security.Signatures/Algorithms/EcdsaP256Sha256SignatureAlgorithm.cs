using System.Security.Cryptography;
using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Security.Signatures.Algorithms;

/// <summary>
/// <c>ecdsa-p256-sha256</c> (RFC 9421, section 3.3.4): ECDSA on P-256 with SHA-256, the signature as <c>r ‖ s</c>
/// (64 bytes), not DER.
/// </summary>
public sealed class EcdsaP256Sha256SignatureAlgorithm : ISignatureAlgorithm
{
    public string Name => "ecdsa-p256-sha256";

    public byte[] Sign(ReadOnlySpan<byte> data, SignatureKey key)
    {
        using var ecdsa = Load(key.PrivateKeyPem ?? throw new InvalidOperationException($"The key '{key.Id}' has no private key."));
        return ecdsa.SignData(data, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
    }

    public bool Verify(ReadOnlySpan<byte> data, ReadOnlySpan<byte> signature, SignatureKey key)
    {
        using var ecdsa = Load(key.PublicKeyPem ?? key.PrivateKeyPem ?? throw new InvalidOperationException($"The key '{key.Id}' has no public key."));
        return ecdsa.VerifyData(data, signature, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
    }

    private static ECDsa Load(string pem)
    {
        var ecdsa = ECDsa.Create();
        ecdsa.ImportFromPem(pem);
        if (ecdsa.KeySize == 256)
            return ecdsa;
        ecdsa.Dispose();
        throw new CryptographicException("ecdsa-p256-sha256 needs a P-256 key.");
    }
}
