using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Passkeys.Abstractions;
using Pottmayer.Tars.Security.Passkeys.Stores;

namespace Pottmayer.Tars.Security.Passkeys.DI;

/// <summary>
/// The passkey pieces, one at a time. An application also registers an engine (for example
/// <c>AddTarsPasskeysFido2</c>), its <see cref="IPasskeyCredentialStore"/> and the options
/// (<see cref="PasskeysOptionsDI.AddTarsPasskeysOptions"/>). Both services here need a <see cref="TimeProvider"/>:
/// register one (<c>TimeProvider.System</c>).
/// </summary>
public static class PasskeysServicesDI
{
    /// <summary>Registers <see cref="PasskeyService"/> as the scoped <see cref="IPasskeyService"/> (the credential store is usually scoped). Needs a <see cref="TimeProvider"/>.</summary>
    public static IServiceCollection AddTarsPasskeys(this IServiceCollection services)
    {
        services.TryAddScoped<IPasskeyService, PasskeyService>();
        return services;
    }

    /// <summary>Registers <see cref="InMemoryPasskeyCeremonyStore"/>: one instance only. Needs a <see cref="TimeProvider"/>.</summary>
    public static IServiceCollection AddTarsPasskeysInMemoryCeremonyStore(this IServiceCollection services)
    {
        services.TryAddSingleton<IPasskeyCeremonyStore, InMemoryPasskeyCeremonyStore>();
        return services;
    }
}
