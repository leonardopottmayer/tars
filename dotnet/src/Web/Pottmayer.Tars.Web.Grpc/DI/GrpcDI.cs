using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Web.Grpc.Abstractions;

namespace Pottmayer.Tars.Web.Grpc.DI;

/// <summary>
/// gRPC clients and servers, one piece at a time: every interceptor needs an <see cref="IGrpcErrorMapper"/>, so call
/// <see cref="AddTarsGrpcErrorMapper"/> too, or register your own mapper.
/// </summary>
public static class GrpcDI
{
    /// <summary>The <see cref="GrpcErrorMapper"/> of spec/grpc.md.</summary>
    public static IServiceCollection AddTarsGrpcErrorMapper(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton<IGrpcErrorMapper, GrpcErrorMapper>();
        return services;
    }

    /// <summary>
    /// The <see cref="TarsGrpcClientInterceptor"/>, for <c>AddGrpcClient&lt;T&gt;().AddInterceptor&lt;TarsGrpcClientInterceptor&gt;()</c>.
    /// It reads failures with the <see cref="IGrpcErrorMapper"/> (<see cref="AddTarsGrpcErrorMapper"/>).
    /// </summary>
    public static IServiceCollection AddTarsGrpcClientInterceptor(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddTransient<TarsGrpcClientInterceptor>();
        return services;
    }
}
