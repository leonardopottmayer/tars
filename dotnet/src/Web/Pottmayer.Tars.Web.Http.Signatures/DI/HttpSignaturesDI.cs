using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Web.Http.Signatures.Abstractions;

namespace Pottmayer.Tars.Web.Http.Signatures.DI;

/// <summary>
/// RFC 9421 HTTP Message Signatures: the signer and the verifier, one per method. Both look algorithms up in the
/// catalog of <c>Pottmayer.Tars.Security.Signatures</c>: register it (<c>AddTarsSignatureAlgorithmCatalog</c>) and the
/// algorithms the application uses (<c>AddTarsSignatureHmacSha256</c>...).
/// </summary>
public static class HttpSignaturesDI
{
    /// <summary>Registers <see cref="HttpMessageSigner"/> as the <see cref="IHttpMessageSigner"/>.</summary>
    public static IServiceCollection AddTarsHttpMessageSigner(this IServiceCollection services)
    {
        services.TryAddSingleton<IHttpMessageSigner, HttpMessageSigner>();
        return services;
    }

    /// <summary>
    /// Registers <see cref="HttpMessageVerifier"/> as the <see cref="IHttpMessageVerifier"/>. It trusts the keys of the
    /// registered <c>ISignatureKeyResolver</c> (<c>AddTarsSignatureKeys</c>, or the application's own) unless the
    /// policy brings its own.
    /// </summary>
    public static IServiceCollection AddTarsHttpMessageVerifier(this IServiceCollection services)
    {
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<IHttpMessageVerifier, HttpMessageVerifier>();
        return services;
    }
}
