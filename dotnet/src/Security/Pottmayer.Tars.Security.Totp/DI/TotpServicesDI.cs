using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Totp.Abstractions;

namespace Pottmayer.Tars.Security.Totp.DI;

/// <summary>
/// The TOTP service. An application also registers an engine (for example <c>AddTarsTotpOtpNet</c>), its
/// <see cref="ITotpCredentialStore"/>, an <c>ISecretProtector</c> (<c>AddTarsSecretProtector</c>) and the options
/// (<see cref="TotpOptionsDI.AddTarsTotpOptions"/>).
/// </summary>
public static class TotpServicesDI
{
    /// <summary>Registers <see cref="TotpService"/> as the scoped <see cref="ITotpService"/> (the credential store is usually scoped).</summary>
    public static IServiceCollection AddTarsTotp(this IServiceCollection services)
    {
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddScoped<ITotpService, TotpService>();
        return services;
    }
}
