using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Data.Abstractions.Keys;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore.DI;

/// <summary>
/// The identity provider's stores over EF Core, one per method. Map the tables with
/// <c>modelBuilder.AddTarsIdentityProvider()</c> in the DbContext of <c>databaseKey</c>; each store needs the
/// <see cref="IDataContextFactory"/> of the tars relational data packages (<c>AddTarsRelationalData</c>).
/// </summary>
public static class IdentityProviderEntityFrameworkCoreDI
{
    /// <summary>Registers <see cref="EntityFrameworkClientStore"/> as the scoped <see cref="IClientStore"/>. Needs an <see cref="IDataContextFactory"/>.</summary>
    public static IServiceCollection AddTarsIdentityProviderEntityFrameworkClientStore(this IServiceCollection services, string databaseKey = DataKeys.Default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(databaseKey);
        services.TryAddScoped<IClientStore>(sp => new EntityFrameworkClientStore(sp.GetRequiredService<IDataContextFactory>(), databaseKey));
        return services;
    }

    /// <summary>Registers <see cref="EntityFrameworkConsentStore"/> as the scoped <see cref="IConsentStore"/>. Needs an <see cref="IDataContextFactory"/>.</summary>
    public static IServiceCollection AddTarsIdentityProviderEntityFrameworkConsentStore(this IServiceCollection services, string databaseKey = DataKeys.Default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(databaseKey);
        services.TryAddScoped<IConsentStore>(sp => new EntityFrameworkConsentStore(sp.GetRequiredService<IDataContextFactory>(), databaseKey));
        return services;
    }

    /// <summary>Registers <see cref="EntityFrameworkArtifactStore"/> as the scoped <see cref="IArtifactStore"/>. Needs an <see cref="IDataContextFactory"/>.</summary>
    public static IServiceCollection AddTarsIdentityProviderEntityFrameworkArtifactStore(this IServiceCollection services, string databaseKey = DataKeys.Default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(databaseKey);
        services.TryAddScoped<IArtifactStore>(sp => new EntityFrameworkArtifactStore(sp.GetRequiredService<IDataContextFactory>(), databaseKey));
        return services;
    }
}
