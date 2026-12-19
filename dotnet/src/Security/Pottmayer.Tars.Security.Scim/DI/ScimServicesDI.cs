using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Security.Scim.Abstractions;
using Pottmayer.Tars.Security.Scim.Stores;

namespace Pottmayer.Tars.Security.Scim.DI;

/// <summary>The SCIM service provider's pieces, one registration per method.</summary>
public static class ScimServicesDI
{
    /// <summary>Registers the scoped <see cref="ScimService"/>. Needs an <see cref="IScimUserStore"/>, an <see cref="IScimGroupStore"/> and a <see cref="TimeProvider"/>.</summary>
    public static IServiceCollection AddTarsScimService(this IServiceCollection services)
    {
        services.TryAddScoped<ScimService>();
        return services;
    }

    /// <summary>Registers <see cref="InMemoryScimUserStore"/> as the singleton <see cref="IScimUserStore"/>. For development and tests.</summary>
    public static IServiceCollection AddTarsScimInMemoryUserStore(this IServiceCollection services)
    {
        services.TryAddSingleton<IScimUserStore, InMemoryScimUserStore>();
        return services;
    }

    /// <summary>Registers <see cref="InMemoryScimGroupStore"/> as the singleton <see cref="IScimGroupStore"/>. For development and tests.</summary>
    public static IServiceCollection AddTarsScimInMemoryGroupStore(this IServiceCollection services)
    {
        services.TryAddSingleton<IScimGroupStore, InMemoryScimGroupStore>();
        return services;
    }
}
