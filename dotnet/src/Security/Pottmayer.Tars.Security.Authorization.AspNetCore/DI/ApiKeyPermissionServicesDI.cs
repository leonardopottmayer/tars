using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Security.Authorization.Abstractions;

namespace Pottmayer.Tars.Security.Authorization.AspNetCore.DI;

public static class ApiKeyPermissionServicesDI
{
    /// <summary>
    /// Wraps the registered <see cref="IPermissionChecker"/> so a request made with a listed API key
    /// never does more than the key lists (see <see cref="ApiKeyClaims"/>). Call it after
    /// <c>AddTarsPermissionChecker</c> (or your own checker); it throws if no checker is registered.
    /// </summary>
    public static IServiceCollection AddTarsApiKeyPermissionBound(this IServiceCollection services)
    {
        var checker = services.LastOrDefault(d => d.ServiceType == typeof(IPermissionChecker))
            ?? throw new InvalidOperationException(
                $"Register an {nameof(IPermissionChecker)} (AddTarsPermissionChecker) before AddTarsApiKeyPermissionBound.");

        services.Remove(checker);
        services.AddHttpContextAccessor();
        services.Add(ServiceDescriptor.Describe(typeof(IPermissionChecker), sp => new ApiKeyPermissionChecker(
            Create(sp, checker), sp.GetRequiredService<IHttpContextAccessor>()), checker.Lifetime));

        return services;
    }

    private static IPermissionChecker Create(IServiceProvider sp, ServiceDescriptor checker) => (IPermissionChecker)(
        checker.ImplementationInstance
        ?? checker.ImplementationFactory?.Invoke(sp)
        ?? ActivatorUtilities.CreateInstance(sp, checker.ImplementationType!));
}
