using System.Security.Claims;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Microsoft.AspNetCore.Http;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Authorization;
using Pottmayer.Tars.Security.Authorization.Abstractions;
using Pottmayer.Tars.Web.Grpc.Abstractions;
using Pottmayer.Tars.Web.Http.Abstractions;

namespace Pottmayer.Tars.Web.Grpc.AspNetCore;

/// <summary>
/// The <see cref="RequiresPermissionAttribute"/>s of the service class and method (spec/grpc.md): a call without a user
/// fails with <c>UNAUTHENTICATED</c>, a user without the permission with <c>PERMISSION_DENIED</c>.
/// </summary>
public sealed class TarsGrpcPermissionInterceptor(AuthorizationGate gate, IHttpErrorMapper problems, IGrpcErrorMapper errors) : Interceptor
{
    public override async Task<TResponse> UnaryServerHandler<TRequest, TResponse>(
        TRequest request, ServerCallContext context, UnaryServerMethod<TRequest, TResponse> continuation)
    {
        await AuthorizeAsync(context);
        return await continuation(request, context);
    }

    public override async Task<TResponse> ClientStreamingServerHandler<TRequest, TResponse>(
        IAsyncStreamReader<TRequest> requestStream, ServerCallContext context, ClientStreamingServerMethod<TRequest, TResponse> continuation)
    {
        await AuthorizeAsync(context);
        return await continuation(requestStream, context);
    }

    public override async Task ServerStreamingServerHandler<TRequest, TResponse>(
        TRequest request, IServerStreamWriter<TResponse> responseStream, ServerCallContext context, ServerStreamingServerMethod<TRequest, TResponse> continuation)
    {
        await AuthorizeAsync(context);
        await continuation(request, responseStream, context);
    }

    public override async Task DuplexStreamingServerHandler<TRequest, TResponse>(
        IAsyncStreamReader<TRequest> requestStream, IServerStreamWriter<TResponse> responseStream, ServerCallContext context, DuplexStreamingServerMethod<TRequest, TResponse> continuation)
    {
        await AuthorizeAsync(context);
        await continuation(requestStream, responseStream, context);
    }

    private async Task AuthorizeAsync(ServerCallContext context)
    {
        var http = context.GetHttpContext();
        var permissions = http.GetEndpoint()?.Metadata.GetOrderedMetadata<RequiresPermissionAttribute>()
            .Select(a => a.Permission).Distinct(StringComparer.Ordinal).ToArray() ?? [];
        if (permissions.Length == 0)
            return;

        var subject = http.User.Identity?.IsAuthenticated == true
            ? http.User.FindFirst("sub")?.Value ?? http.User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            : null;
        var error = subject is null
            ? Error.Unauthorized(TarsErrorCodes.Unauthorized, string.Empty)
            : await gate.CheckAsync(subject, permissions, context.CancellationToken);
        if (error is not null)
            throw errors.ToRpcException(problems.Map(error));
    }
}
