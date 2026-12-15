using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Passkeys.Abstractions;

namespace Pottmayer.Tars.Security.Passkeys.Fido2.DI;

public static class PasskeysFido2DI
{
    /// <summary>Registers <see cref="Fido2PasskeyEngine"/> as the <see cref="IPasskeyEngine"/>.</summary>
    public static IServiceCollection AddTarsPasskeysFido2(this IServiceCollection services)
    {
        services.TryAddSingleton<IPasskeyEngine, Fido2PasskeyEngine>();
        return services;
    }
}
