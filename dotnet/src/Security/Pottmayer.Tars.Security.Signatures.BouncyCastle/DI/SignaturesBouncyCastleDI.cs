using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Signatures.Abstractions;

namespace Pottmayer.Tars.Security.Signatures.BouncyCastle.DI;

public static class SignaturesBouncyCastleDI
{
    /// <summary>Registers <see cref="BouncyCastleEd25519SignatureAlgorithm"/> as the <c>ed25519</c> <see cref="ISignatureAlgorithm"/>.</summary>
    public static IServiceCollection AddTarsSignatureEd25519BouncyCastle(this IServiceCollection services)
    {
        services.TryAddEnumerable(ServiceDescriptor.Singleton<ISignatureAlgorithm, BouncyCastleEd25519SignatureAlgorithm>());
        return services;
    }
}
