using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml.ITfoxtec.DI;

public static class SamlITfoxtecDI
{
    /// <summary>Registers <see cref="ITfoxtecSamlEngine"/> as the singleton <see cref="ISamlEngine"/>. Needs nothing.</summary>
    public static IServiceCollection AddTarsSamlITfoxtecEngine(this IServiceCollection services)
    {
        services.TryAddSingleton<ISamlEngine, ITfoxtecSamlEngine>();
        return services;
    }
}
