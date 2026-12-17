using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;
using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Security.Signatures.BouncyCastle;

/// <summary>
/// <c>ed25519</c> (RFC 9421, section 3.3.6; RFC 8032) over BouncyCastle, since .NET has no Ed25519 of its own. Keys
/// are PEM: PKCS#8 for the private key, SubjectPublicKeyInfo for the public one.
/// </summary>
public sealed class BouncyCastleEd25519SignatureAlgorithm : ISignatureAlgorithm
{
    public string Name => "ed25519";

    public byte[] Sign(ReadOnlySpan<byte> data, SignatureKey key)
    {
        var signer = new Ed25519Signer();
        signer.Init(true, PrivateKey(key) ?? throw new InvalidOperationException($"The key '{key.Id}' has no private key."));
        signer.BlockUpdate(data);
        return signer.GenerateSignature();
    }

    public bool Verify(ReadOnlySpan<byte> data, ReadOnlySpan<byte> signature, SignatureKey key)
    {
        var publicKey = key.PublicKeyPem is { } pem
            ? (Ed25519PublicKeyParameters)PublicKeyFactory.CreateKey(Der(pem))
            : PrivateKey(key)?.GeneratePublicKey() ?? throw new InvalidOperationException($"The key '{key.Id}' has no public key.");
        var signer = new Ed25519Signer();
        signer.Init(false, publicKey);
        signer.BlockUpdate(data);
        return signer.VerifySignature(signature.ToArray());
    }

    private static Ed25519PrivateKeyParameters? PrivateKey(SignatureKey key)
        => key.PrivateKeyPem is { } pem ? (Ed25519PrivateKeyParameters)PrivateKeyFactory.CreateKey(Der(pem)) : null;

    private static byte[] Der(string pem)
        => Convert.FromBase64String(string.Concat(pem.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0 && !l.StartsWith("-----", StringComparison.Ordinal))));
}
