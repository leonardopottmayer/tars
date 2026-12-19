using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Clients;
using Pottmayer.Tars.Security.Identity.Provider.Interactions;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Stores;

namespace Pottmayer.Tars.Security.Identity.Provider.DI;

/// <summary>
/// The engine-neutral provider pieces, one registration per method. Each method registers only its own piece; its
/// summary names what else it needs. An application also registers the options
/// (<see cref="IdentityProviderOptionsDI.AddTarsIdentityProviderOptions"/>), a <see cref="TimeProvider"/>, its
/// <see cref="IProviderUserService"/>, the three stores (in memory below, or a database package) and an engine
/// (for example <c>AddTarsIdentityProviderOpenIddict</c>).
/// </summary>
public static class IdentityProviderServicesDI
{
    /// <summary>
    /// Registers <see cref="ClientDirectory"/> as the scoped <see cref="IClientDirectory"/>. Needs the options, an
    /// <see cref="IClientStore"/> and the <see cref="ClientIdMetadataDocumentFetcher"/>.
    /// </summary>
    public static IServiceCollection AddTarsIdentityProviderClientDirectory(this IServiceCollection services)
    {
        services.TryAddScoped<IClientDirectory, ClientDirectory>();
        return services;
    }

    /// <summary>
    /// Registers the named <see cref="HttpClient"/> the <see cref="ClientIdMetadataDocumentFetcher"/> uses: it connects
    /// only to public addresses (unless the options allow others) and follows no redirects. Needs the options.
    /// </summary>
    public static IServiceCollection AddTarsIdentityProviderClientIdMetadataDocumentHttpClient(this IServiceCollection services)
    {
        services.AddHttpClient(ClientIdMetadataDocumentFetcher.HttpClientName)
            .ConfigurePrimaryHttpMessageHandler(sp =>
                sp.GetRequiredService<IOptions<IdentityProviderOptions>>().Value.ClientIdMetadataDocuments.AllowNonPublicAddresses
                    ? new SocketsHttpHandler { AllowAutoRedirect = false }
                    : PublicAddressGuard.CreateHandler());
        return services;
    }

    /// <summary>
    /// Registers the singleton <see cref="ClientIdMetadataDocumentFetcher"/>, which reads and caches Client ID Metadata
    /// Documents. Needs the options, a <see cref="TimeProvider"/> and its HTTP client
    /// (<see cref="AddTarsIdentityProviderClientIdMetadataDocumentHttpClient"/>).
    /// </summary>
    public static IServiceCollection AddTarsIdentityProviderClientIdMetadataDocumentFetcher(this IServiceCollection services)
    {
        services.TryAddSingleton<ClientIdMetadataDocumentFetcher>();
        return services;
    }

    /// <summary>
    /// Registers the scoped <see cref="ClientRegistrationService"/> (dynamic client registration, RFC 7591). Needs the
    /// options, an <see cref="IClientStore"/> and a <see cref="TimeProvider"/>.
    /// </summary>
    public static IServiceCollection AddTarsIdentityProviderClientRegistration(this IServiceCollection services)
    {
        services.TryAddScoped<ClientRegistrationService>();
        return services;
    }

    /// <summary>
    /// Registers the scoped <see cref="InteractionService"/> (login and consent screens). Needs the options, an
    /// <see cref="IArtifactStore"/>, an <see cref="IConsentStore"/>, an <see cref="IClientDirectory"/> and a
    /// <see cref="TimeProvider"/>.
    /// </summary>
    public static IServiceCollection AddTarsIdentityProviderInteractions(this IServiceCollection services)
    {
        services.TryAddScoped<InteractionService>();
        return services;
    }

    /// <summary>Registers <see cref="InMemoryClientStore"/> as the singleton <see cref="IClientStore"/>. For development and tests.</summary>
    public static IServiceCollection AddTarsIdentityProviderInMemoryClientStore(this IServiceCollection services)
    {
        services.TryAddSingleton<IClientStore, InMemoryClientStore>();
        return services;
    }

    /// <summary>Registers <see cref="InMemoryConsentStore"/> as the singleton <see cref="IConsentStore"/>. For development and tests.</summary>
    public static IServiceCollection AddTarsIdentityProviderInMemoryConsentStore(this IServiceCollection services)
    {
        services.TryAddSingleton<IConsentStore, InMemoryConsentStore>();
        return services;
    }

    /// <summary>Registers <see cref="InMemoryArtifactStore"/> as the singleton <see cref="IArtifactStore"/>. For development and tests.</summary>
    public static IServiceCollection AddTarsIdentityProviderInMemoryArtifactStore(this IServiceCollection services)
    {
        services.TryAddSingleton<IArtifactStore, InMemoryArtifactStore>();
        return services;
    }
}
