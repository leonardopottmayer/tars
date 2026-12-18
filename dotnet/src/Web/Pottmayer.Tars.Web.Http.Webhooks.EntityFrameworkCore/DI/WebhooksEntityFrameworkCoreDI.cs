using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Data.Abstractions.Keys;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore.DI;

/// <summary>
/// The webhook tables over EF Core, one piece per method. Map them with <c>modelBuilder.AddTarsWebhooks()</c> in the
/// DbContext of the module that publishes, then register what the application uses:
/// </summary>
/// <remarks>
/// <code>
/// services.AddTarsWebhookEndpointRepository();   // manage endpoints
/// services.AddTarsWebhookMessageRepository();    // the publisher and the store use it
/// services.AddTarsWebhookPublisher();            // needs an IWebhookPayloadSerializer and a TimeProvider
/// services.AddTarsWebhookStore("orders");        // what the dispatcher drains
/// </code>
/// The serializer, the sender and the dispatcher come from <c>Pottmayer.Tars.Web.Http.Webhooks</c>.
/// </remarks>
public static class WebhooksEntityFrameworkCoreDI
{
    /// <summary>Registers <see cref="IWebhookEndpointRepository"/>.</summary>
    public static IServiceCollection AddTarsWebhookEndpointRepository(this IServiceCollection services)
    {
        services.TryAddTransient<IWebhookEndpointRepository, WebhookEndpointRepository>();
        return services;
    }

    /// <summary>Registers <see cref="IWebhookMessageRepository"/>.</summary>
    public static IServiceCollection AddTarsWebhookMessageRepository(this IServiceCollection services)
    {
        services.TryAddTransient<IWebhookMessageRepository, WebhookMessageRepository>();
        return services;
    }

    /// <summary>
    /// Registers <see cref="EntityFrameworkWebhookPublisher"/> as the <see cref="IWebhookPublisher"/>. It reads the
    /// endpoints and writes the messages through both repositories, and needs a <see cref="TimeProvider"/>.
    /// </summary>
    public static IServiceCollection AddTarsWebhookPublisher(this IServiceCollection services)
    {
        services.TryAddSingleton<IWebhookPublisher, EntityFrameworkWebhookPublisher>();
        return services;
    }

    /// <summary>
    /// Registers the webhook tables of <paramref name="databaseKey"/> as the <see cref="IWebhookDeliveryStore"/> the
    /// dispatcher drains, through <see cref="IWebhookMessageRepository"/>.
    /// </summary>
    public static IServiceCollection AddTarsWebhookStore(this IServiceCollection services, string databaseKey = DataKeys.Default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(databaseKey);
        services.TryAddSingleton<IWebhookDeliveryStore>(sp => new EntityFrameworkWebhookDeliveryStore(sp.GetRequiredService<IServiceScopeFactory>(), databaseKey));
        return services;
    }
}
