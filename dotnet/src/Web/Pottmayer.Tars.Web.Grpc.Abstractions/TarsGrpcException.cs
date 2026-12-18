using Grpc.Core;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.Abstractions;

namespace Pottmayer.Tars.Web.Grpc.Abstractions;

/// <summary>
/// A failed gRPC call, read as a Tars error: <see cref="Error"/> (the code, the type, the detail) and the validation
/// <see cref="FieldErrors"/>. An <see cref="IExpectedException"/>, so an HTTP endpoint that lets it through answers the
/// same Problem Details.
/// </summary>
public sealed class TarsGrpcException(Error error, IReadOnlyList<HttpProblemError>? fieldErrors, StatusCode statusCode, RpcException inner)
    : Exception(error.Message, inner), IExpectedException
{
    public Error Error { get; } = error;

    /// <summary>The <c>google.rpc.BadRequest</c> field violations, as Problem Details <c>errors</c>.</summary>
    public IReadOnlyList<HttpProblemError>? FieldErrors { get; } = fieldErrors;

    /// <summary>The gRPC status code of the call.</summary>
    public StatusCode StatusCode { get; } = statusCode;

    public IReadOnlyList<Error> Errors => [Error];
}
