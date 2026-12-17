using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Security.Signatures;

/// <summary>Trusts a fixed list of keys, for keys that live in configuration.</summary>
public sealed class InMemorySignatureKeyResolver(IEnumerable<SignatureKey> keys) : ISignatureKeyResolver
{
    private readonly Dictionary<string, SignatureKey> _keys = keys.ToDictionary(k => k.Id, StringComparer.Ordinal);

    public ValueTask<SignatureKey?> FindAsync(string keyId, CancellationToken cancellationToken = default)
        => ValueTask.FromResult(_keys.GetValueOrDefault(keyId));
}
