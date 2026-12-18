using System.Diagnostics;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Observability.Abstractions;
using Pottmayer.Tars.Web.Grpc.Abstractions;

namespace Pottmayer.Tars.Web.Grpc;

/// <summary>
/// The client side of spec/grpc.md: every call carries the current correlation id (<c>x-correlation-id</c>) and tenant
/// (<c>x-tenant-key</c>), and a failed unary call throws a <see cref="TarsGrpcException"/> with the Tars error the server
/// sent. Add it to a client with <c>AddGrpcClient&lt;T&gt;().AddInterceptor&lt;TarsGrpcClientInterceptor&gt;()</c>; the access
/// token goes in with gRPC's own call credentials (<c>AddCallCredentials</c>).
/// </summary>
public sealed class TarsGrpcClientInterceptor(IServiceProvider services, IGrpcErrorMapper errors) : Interceptor
{
    public const string CorrelationKey = "x-correlation-id";
    public const string TenantKey = "x-tenant-key";

    public override AsyncUnaryCall<TResponse> AsyncUnaryCall<TRequest, TResponse>(
        TRequest request, ClientInterceptorContext<TRequest, TResponse> context, AsyncUnaryCallContinuation<TRequest, TResponse> continuation)
    {
        var call = continuation(request, WithMetadata(context));
        return new AsyncUnaryCall<TResponse>(ReadErrorsAsync(call.ResponseAsync), call.ResponseHeadersAsync, call.GetStatus, call.GetTrailers, call.Dispose);
    }

    public override TResponse BlockingUnaryCall<TRequest, TResponse>(
        TRequest request, ClientInterceptorContext<TRequest, TResponse> context, BlockingUnaryCallContinuation<TRequest, TResponse> continuation)
    {
        try { return continuation(request, WithMetadata(context)); }
        catch (RpcException e) { throw errors.FromRpcException(e); }
    }

    public override AsyncServerStreamingCall<TResponse> AsyncServerStreamingCall<TRequest, TResponse>(
        TRequest request, ClientInterceptorContext<TRequest, TResponse> context, AsyncServerStreamingCallContinuation<TRequest, TResponse> continuation)
        => continuation(request, WithMetadata(context));

    public override AsyncClientStreamingCall<TRequest, TResponse> AsyncClientStreamingCall<TRequest, TResponse>(
        ClientInterceptorContext<TRequest, TResponse> context, AsyncClientStreamingCallContinuation<TRequest, TResponse> continuation)
        => continuation(WithMetadata(context));

    public override AsyncDuplexStreamingCall<TRequest, TResponse> AsyncDuplexStreamingCall<TRequest, TResponse>(
        ClientInterceptorContext<TRequest, TResponse> context, AsyncDuplexStreamingCallContinuation<TRequest, TResponse> continuation)
        => continuation(WithMetadata(context));

    private async Task<TResponse> ReadErrorsAsync<TResponse>(Task<TResponse> response)
    {
        try { return await response; }
        catch (RpcException e) { throw errors.FromRpcException(e); }
    }

    private ClientInterceptorContext<TRequest, TResponse> WithMetadata<TRequest, TResponse>(ClientInterceptorContext<TRequest, TResponse> context)
        where TRequest : class where TResponse : class
    {
        var headers = new Metadata();
        foreach (var entry in context.Options.Headers ?? [])
            headers.Add(entry);
        if (headers.Get(CorrelationKey) is null && CurrentCorrelationId() is { } correlationId)
            headers.Add(CorrelationKey, correlationId);
        if (headers.Get(TenantKey) is null && services.GetService<ITenantContextAccessor>()?.Current is { IsResolved: true, TenantKey: { } tenant })
            headers.Add(TenantKey, tenant);
        return new ClientInterceptorContext<TRequest, TResponse>(context.Method, context.Host, context.Options.WithHeaders(headers));
    }

    /// <summary>The correlation id the request span carries (the Tars correlation middleware tags it), else the trace id.</summary>
    private static string? CurrentCorrelationId()
    {
        for (var activity = Activity.Current; activity is not null; activity = activity.Parent)
        {
            if (activity.GetTagItem(TarsCorrelation.PropertyName) is string id)
                return id;
        }
        return Activity.Current?.TraceId.ToString();
    }
}
