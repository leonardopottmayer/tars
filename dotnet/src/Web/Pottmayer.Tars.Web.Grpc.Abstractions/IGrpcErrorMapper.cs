using Grpc.Core;
using Pottmayer.Tars.Web.Http.Abstractions;

namespace Pottmayer.Tars.Web.Grpc.Abstractions;

/// <summary>
/// Tars errors over gRPC (spec/grpc.md): the Problem Details body of a failure as a gRPC status with a
/// <c>google.rpc.Status</c> in <c>grpc-status-details-bin</c>, and back. Register your own to change the mapping.
/// </summary>
public interface IGrpcErrorMapper
{
    /// <summary>The status a server answers for <paramref name="problem"/>.</summary>
    RpcException ToRpcException(HttpProblem problem);

    /// <summary>The Tars error a client reads from a failed call.</summary>
    TarsGrpcException FromRpcException(RpcException exception);
}
