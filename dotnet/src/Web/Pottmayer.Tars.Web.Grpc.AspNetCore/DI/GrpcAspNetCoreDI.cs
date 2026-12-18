using Grpc.AspNetCore.Server;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Web.Grpc.Abstractions;

namespace Pottmayer.Tars.Web.Grpc.AspNetCore.DI;

/// <summary>
/// gRPC services the Tars way (spec/grpc.md), one piece at a time. The correlation id, the user and the tenant come from
/// the same middlewares as HTTP requests (gRPC metadata are HTTP/2 headers); these add the errors and the permissions.
/// </summary>
public static class GrpcAspNetCoreDI
{
    /// <summary>Answers what a service method throws with the gRPC status of its Tars error (<see cref="TarsGrpcErrorInterceptor"/>).</summary>
    public static IServiceCollection AddTarsGrpcErrorInterceptor(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.Configure<GrpcServiceOptions>(o => o.Interceptors.Add<TarsGrpcErrorInterceptor>());
        return services.RequireGrpcErrorMapper();
    }

    /// <summary>
    /// Checks the <c>[RequiresPermission]</c> of each service method (<see cref="TarsGrpcPermissionInterceptor"/>), through
    /// the Tars authorization services (<c>Pottmayer.Tars.Security.Authorization</c>).
    /// </summary>
    public static IServiceCollection AddTarsGrpcPermissionInterceptor(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.Configure<GrpcServiceOptions>(o => o.Interceptors.Add<TarsGrpcPermissionInterceptor>());
        return services.RequireGrpcErrorMapper();
    }

    /// <summary>
    /// Turns the HTTP refusals of the middlewares after it (authentication, tenant, rate limits) into gRPC statuses for gRPC
    /// requests. Put it before them.
    /// </summary>
    public static IApplicationBuilder UseTarsGrpcErrors(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        if (app.ApplicationServices.GetService<IGrpcErrorMapper>() is null)
            throw new InvalidOperationException(MissingMapper);
        return app.UseMiddleware<TarsGrpcProblemsMiddleware>();
    }

    private const string MissingMapper = "The Tars gRPC interceptors and UseTarsGrpcErrors need an IGrpcErrorMapper: call AddTarsGrpcErrorMapper, or register your own.";

    // The interceptors are created per call, so a missing mapper would only show on the first call: check it when the host starts.
    private static IServiceCollection RequireGrpcErrorMapper(this IServiceCollection services)
    {
        services.AddOptions<GrpcServiceOptions>()
            .Validate<IServiceProvider>((_, sp) => sp.GetService<IGrpcErrorMapper>() is not null, MissingMapper)
            .ValidateOnStart();
        return services;
    }
}
