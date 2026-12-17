using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Data.Abstractions.Keys;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;

namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore.DI;

/// <summary>
/// The webhook tables over EF Core, one piece at a time. Map them with <c>modelBuilder.AddTarsWebhooks()</c> in the
/// DbContext of the module that publishes; the payload serializer, sender and dispatcher come from
/// <c>Pottmayer.Tars.Web.Http.Webhooks</c>.
/// </summary>
public static class WebhooksEntityFrameworkCoreDI
{
    /// <summary>Registers <see cref="IWebhookEndpointRepository"/> and <see cref="IWebhookMessageRepository"/>.</summary>
    public static IServiceCollection AddTarsWebhookRepositories(this IServiceCollection services)
    {
        services.TryAddTransient<IWebhookEndpointRepository, WebhookEndpointRepository>();
        services.TryAddTransient<IWebhookMessageRepository, WebhookMessageRepository>();
        return services;
    }

    /// <summary>Registers <see cref="EntityFrameworkWebhookPublisher"/> as the <see cref="IWebhookPublisher"/>.</summary>
    public static IServiceCollection AddTarsWebhookPublisher(this IServiceCollection services)
    {
        services.AddTarsWebhookRepositories();
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<IWebhookPublisher, EntityFrameworkWebhookPublisher>();
        return services;
    }

    /// <summary>Registers the webhook tables of <paramref name="databaseKey"/> as the <see cref="IWebhookDeliveryStore"/> the dispatcher drains.</summary>
    public static IServiceCollection AddTarsWebhookStore(this IServiceCollection services, string databaseKey = DataKeys.Default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(databaseKey);
        services.AddTarsWebhookRepositories();
        services.TryAddSingleton<IWebhookDeliveryStore>(sp => new EntityFrameworkWebhookDeliveryStore(sp.GetRequiredService<IServiceScopeFactory>(), databaseKey));
        return services;
    }
}
