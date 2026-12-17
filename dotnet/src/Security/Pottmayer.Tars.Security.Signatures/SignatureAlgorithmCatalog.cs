using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Security.Signatures;

/// <summary>
/// The registered <see cref="ISignatureAlgorithm"/>s by name. When two share a name, the one registered first wins, so
/// an application that registers its own before Tars' keeps it.
/// </summary>
public sealed class SignatureAlgorithmCatalog
{
    private readonly Dictionary<string, ISignatureAlgorithm> _byName = new(StringComparer.Ordinal);

    public SignatureAlgorithmCatalog(IEnumerable<ISignatureAlgorithm> algorithms)
    {
        foreach (var algorithm in algorithms)
            _byName.TryAdd(algorithm.Name, algorithm);
    }

    /// <summary>The algorithm named <paramref name="name"/>, or <c>null</c> when none is registered.</summary>
    public ISignatureAlgorithm? Find(string name) => _byName.GetValueOrDefault(name);

    /// <summary>The algorithm named <paramref name="name"/>; throws, naming the fix, when none is registered.</summary>
    public ISignatureAlgorithm Get(string name)
        => Find(name) ?? throw new InvalidOperationException(
            $"No signature algorithm '{name}' is registered. Register it (for example AddTarsSignatureHmacSha256, or " +
            "AddTarsSignatureEd25519BouncyCastle for ed25519).");
}
