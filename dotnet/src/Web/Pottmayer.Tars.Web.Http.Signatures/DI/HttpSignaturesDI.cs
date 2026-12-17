using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Signatures.DI;
using Pottmayer.Tars.Web.Http.Signatures.Abstractions;

namespace Pottmayer.Tars.Web.Http.Signatures.DI;

/// <summary>
/// RFC 9421 HTTP Message Signatures: the signer and the verifier, one at a time. The algorithms and keys come from
/// <c>Pottmayer.Tars.Security.Signatures</c> (<c>AddTarsSignatureHmacSha256</c>, <c>AddTarsSignatureKeys</c>...).
/// </summary>
public static class HttpSignaturesDI
{
    /// <summary>Registers <see cref="HttpMessageSigner"/> as the <see cref="IHttpMessageSigner"/>.</summary>
    public static IServiceCollection AddTarsHttpMessageSigner(this IServiceCollection services)
    {
        services.AddTarsSignatureAlgorithmCatalog();
        services.TryAddSingleton<IHttpMessageSigner, HttpMessageSigner>();
        return services;
    }

    /// <summary>
    /// Registers <see cref="HttpMessageVerifier"/> as the <see cref="IHttpMessageVerifier"/>. It needs an
    /// <c>ISignatureKeyResolver</c>: <c>AddTarsSignatureKeys</c>, or the application's own.
    /// </summary>
    public static IServiceCollection AddTarsHttpMessageVerifier(this IServiceCollection services)
    {
        services.AddTarsSignatureAlgorithmCatalog();
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<IHttpMessageVerifier, HttpMessageVerifier>();
        return services;
    }
}
