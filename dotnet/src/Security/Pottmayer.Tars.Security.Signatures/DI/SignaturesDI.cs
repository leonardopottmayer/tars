using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Security.Signatures.Algorithms;

namespace Pottmayer.Tars.Security.Signatures.DI;

/// <summary>
/// Signature algorithms and keys, registered one piece at a time. Register the algorithms the application uses
/// (<c>ed25519</c> comes from an adapter such as <c>AddTarsSignatureEd25519BouncyCastle</c>); an algorithm or key
/// resolver registered before these wins.
/// </summary>
public static class SignaturesDI
{
    /// <summary>Registers <c>hmac-sha256</c>.</summary>
    public static IServiceCollection AddTarsSignatureHmacSha256(this IServiceCollection services)
    {
        services.TryAddEnumerable(ServiceDescriptor.Singleton<ISignatureAlgorithm, HmacSha256SignatureAlgorithm>());
        return services;
    }

    /// <summary>Registers <c>ecdsa-p256-sha256</c>.</summary>
    public static IServiceCollection AddTarsSignatureEcdsaP256Sha256(this IServiceCollection services)
    {
        services.TryAddEnumerable(ServiceDescriptor.Singleton<ISignatureAlgorithm, EcdsaP256Sha256SignatureAlgorithm>());
        return services;
    }

    /// <summary>Registers <c>rsa-pss-sha512</c>.</summary>
    public static IServiceCollection AddTarsSignatureRsaPssSha512(this IServiceCollection services)
    {
        services.TryAddEnumerable(ServiceDescriptor.Singleton<ISignatureAlgorithm, RsaPssSha512SignatureAlgorithm>());
        return services;
    }

    /// <summary>Registers the <see cref="SignatureAlgorithmCatalog"/> signers and verifiers look algorithms up in.</summary>
    public static IServiceCollection AddTarsSignatureAlgorithmCatalog(this IServiceCollection services)
    {
        services.TryAddSingleton<SignatureAlgorithmCatalog>();
        return services;
    }

    /// <summary>Trusts a fixed list of keys (<see cref="InMemorySignatureKeyResolver"/>).</summary>
    public static IServiceCollection AddTarsSignatureKeys(this IServiceCollection services, params IEnumerable<SignatureKey> keys)
    {
        services.TryAddSingleton<ISignatureKeyResolver>(new InMemorySignatureKeyResolver(keys));
        return services;
    }
}
