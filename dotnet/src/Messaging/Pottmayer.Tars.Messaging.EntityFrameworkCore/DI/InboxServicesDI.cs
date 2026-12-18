using System.Reflection;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Pottmayer.Tars.Data.Abstractions.UnitOfWork;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;

namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.DI;

/// <summary>
/// The pieces of the inbox, registered one at a time: the store, and the decoration of a module's
/// handlers.
/// </summary>
/// <remarks>
/// <code>
/// services.AddSingleton(TimeProvider.System);                             // the inbox stamps processed events
/// services.AddTarsIntegrationEventHandlers(typeof(AgendaModule).Assembly); // the handlers first
/// services.AddTarsInboxStore();
/// services.AddTarsInbox(typeof(AgendaModule).Assembly, databaseKey: "agenda");
/// // and modelBuilder.AddTarsInbox(schema: "agenda") on that database's DbContext
/// </code>
/// </remarks>
public static class InboxServicesDI
{
    /// <summary>Registers <see cref="IInboxRepository"/>. Transient, like other Tars repositories.</summary>
    public static IServiceCollection AddTarsInboxStore(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddTransient<IInboxRepository, InboxRepository>();
        return services;
    }

    /// <summary>
    /// Wraps every <see cref="IIntegrationEventHandler{T}"/> already registered from
    /// <paramref name="assembly"/> in an <see cref="InboxIntegrationEventHandler{T}"/> on
    /// <paramref name="databaseKey"/>, the database those handlers write to. Each handler is its own
    /// consumer, named after its type, so a redelivery skips only the handlers that already succeeded.
    /// The decorators need a <see cref="TimeProvider"/>: register one (<c>TimeProvider.System</c>).
    /// </summary>
    /// <exception cref="InvalidOperationException">No handler from the assembly is registered yet.</exception>
    public static IServiceCollection AddTarsInbox(this IServiceCollection services, Assembly assembly, string databaseKey)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(assembly);
        ArgumentException.ThrowIfNullOrWhiteSpace(databaseKey);

        var handlers = services
            .Select((descriptor, index) => (descriptor, index))
            .Where(x => x.descriptor is { IsKeyedService: false, ImplementationType: { } type }
                && type.Assembly == assembly
                && x.descriptor.ServiceType.IsGenericType
                && x.descriptor.ServiceType.GetGenericTypeDefinition() == typeof(IIntegrationEventHandler<>))
            .ToList();

        if (handlers.Count == 0)
        {
            throw new InvalidOperationException(
                $"AddTarsInbox found no IIntegrationEventHandler<T> registered from {assembly.GetName().Name}. " +
                "Register the handlers first (AddTarsIntegrationEventHandlers, or the broker provider), then call AddTarsInbox.");
        }

        foreach (var (descriptor, index) in handlers)
        {
            var handlerType = descriptor.ImplementationType!;
            var eventType = descriptor.ServiceType.GetGenericArguments()[0];
            var decoratorType = typeof(InboxIntegrationEventHandler<>).MakeGenericType(eventType);
            var loggerType = typeof(ILogger<>).MakeGenericType(decoratorType);
            var consumer = handlerType.FullName ?? handlerType.Name;

            services[index] = ServiceDescriptor.Describe(
                descriptor.ServiceType,
                sp => Activator.CreateInstance(
                    decoratorType,
                    ActivatorUtilities.CreateInstance(sp, handlerType),
                    sp.GetRequiredService<IUnitOfWorkFactory>(),
                    databaseKey,
                    consumer,
                    sp.GetRequiredService<TimeProvider>(),
                    sp.GetRequiredService(loggerType))!,
                descriptor.Lifetime);
        }

        return services;
    }
}
