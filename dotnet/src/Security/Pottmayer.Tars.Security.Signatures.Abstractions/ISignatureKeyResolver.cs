namespace Pottmayer.Tars.Security.Signatures.Abstractions;

/// <summary>Finds a trusted key by its id. A key the resolver doesn't know is not trusted.</summary>
public interface ISignatureKeyResolver
{
    /// <summary>The key with <paramref name="keyId"/>, or <c>null</c> when it is not trusted.</summary>
    ValueTask<SignatureKey?> FindAsync(string keyId, CancellationToken cancellationToken = default);
}
