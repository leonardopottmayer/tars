using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Totp.Abstractions;

namespace Pottmayer.Tars.Security.Totp.DI;

/// <summary>
/// The TOTP service. An application also registers an engine (for example <c>AddTarsTotpOtpNet</c>), its
/// <see cref="ITotpCredentialStore"/>, an <c>ISecretProtector</c> (<c>AddTarsSecretProtector</c>) and the options
/// (<see cref="TotpOptionsDI.AddTarsTotpOptions"/>), and a <see cref="TimeProvider"/> (<c>TimeProvider.System</c>).
/// </summary>
public static class TotpServicesDI
{
    /// <summary>Registers <see cref="TotpService"/> as the scoped <see cref="ITotpService"/> (the credential store is usually scoped). Needs a <see cref="TimeProvider"/>.</summary>
    public static IServiceCollection AddTarsTotp(this IServiceCollection services)
    {
        services.TryAddScoped<ITotpService, TotpService>();
        return services;
    }
}
