using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Totp.Abstractions;

namespace Pottmayer.Tars.Security.Totp.OtpNet.DI;

public static class TotpOtpNetDI
{
    /// <summary>Registers <see cref="OtpNetTotpEngine"/> as the <see cref="ITotpEngine"/>.</summary>
    public static IServiceCollection AddTarsTotpOtpNet(this IServiceCollection services)
    {
        services.TryAddSingleton<ITotpEngine, OtpNetTotpEngine>();
        return services;
    }
}
