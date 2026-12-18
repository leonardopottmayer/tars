using Google.Protobuf.WellKnownTypes;
using Google.Rpc;
using Grpc.Core;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Grpc.Abstractions;
using Pottmayer.Tars.Web.Http.Abstractions;
using Status = Google.Rpc.Status;

namespace Pottmayer.Tars.Web.Grpc;

/// <summary>The mapping of spec/grpc.md.</summary>
public sealed class GrpcErrorMapper : IGrpcErrorMapper
{
    /// <summary>The <c>ErrorInfo</c> domain of Tars errors.</summary>
    public const string Domain = "tars";

    public RpcException ToRpcException(HttpProblem problem)
    {
        ArgumentNullException.ThrowIfNull(problem);
        var status = new Status
        {
            Code = (int)StatusCodeFor(problem.Status),
            Message = problem.Detail ?? problem.Title,
            Details = { Any.Pack(new ErrorInfo { Reason = problem.Code, Domain = Domain }) },
        };
        if (problem.Errors is { Count: > 0 } errors)
        {
            var badRequest = new BadRequest();
            foreach (var e in errors)
                badRequest.FieldViolations.Add(new BadRequest.Types.FieldViolation { Field = e.Pointer, Description = e.Detail, Reason = e.Code ?? "" });
            status.Details.Add(Any.Pack(badRequest));
        }
        return status.ToRpcException();
    }

    public TarsGrpcException FromRpcException(RpcException exception)
    {
        ArgumentNullException.ThrowIfNull(exception);
        var code = exception.StatusCode;
        var type = TypeFor(code);
        var details = exception.GetRpcStatus()?.Details ?? [];
        var reason = details.Where(d => d.Is(ErrorInfo.Descriptor)).Select(d => d.Unpack<ErrorInfo>()).FirstOrDefault(i => i.Domain == Domain)?.Reason;
        var fieldErrors = details.Where(d => d.Is(BadRequest.Descriptor)).Select(d => d.Unpack<BadRequest>()).FirstOrDefault()?.FieldViolations
            .Select(v => new HttpProblemError(v.Field, v.Description, v.Reason is { Length: > 0 } r ? r : null))
            .ToList();

        // Validation errors also go in the error's metadata, keyed so that HttpProblemError.PointerFor gives the pointer back.
        var metadata = type == ErrorType.Validation && fieldErrors is { Count: > 0 }
            ? fieldErrors.ToDictionary(e => e.Pointer.TrimStart('#', '/').Replace('/', '.'), e => (object?)e.Detail)
            : null;
        var error = new Error(reason ?? FallbackCode(type), exception.Status.Detail, type, metadata);
        return new TarsGrpcException(error, fieldErrors, code, exception);
    }

    /// <summary>The gRPC code of an HTTP status.</summary>
    public static StatusCode StatusCodeFor(int httpStatus) => httpStatus switch
    {
        400 => StatusCode.InvalidArgument,
        401 => StatusCode.Unauthenticated,
        403 => StatusCode.PermissionDenied,
        404 => StatusCode.NotFound,
        409 => StatusCode.AlreadyExists,
        422 => StatusCode.FailedPrecondition,
        429 => StatusCode.ResourceExhausted,
        503 => StatusCode.Unavailable,
        >= 500 => StatusCode.Internal,
        _ => StatusCode.Unknown,
    };

    /// <summary>The Tars error type of a gRPC code.</summary>
    public static ErrorType TypeFor(StatusCode code) => code switch
    {
        StatusCode.InvalidArgument or StatusCode.OutOfRange => ErrorType.Validation,
        StatusCode.Unauthenticated => ErrorType.Unauthorized,
        StatusCode.PermissionDenied => ErrorType.Forbidden,
        StatusCode.NotFound => ErrorType.NotFound,
        StatusCode.AlreadyExists or StatusCode.Aborted => ErrorType.Conflict,
        StatusCode.FailedPrecondition => ErrorType.Business,
        _ => ErrorType.Unexpected,
    };

    private static string FallbackCode(ErrorType type) => type switch
    {
        ErrorType.Validation => TarsErrorCodes.Validation,
        ErrorType.Unauthorized => TarsErrorCodes.Unauthorized,
        ErrorType.Forbidden => TarsErrorCodes.Forbidden,
        ErrorType.NotFound => TarsErrorCodes.NotFound,
        ErrorType.Conflict => TarsErrorCodes.Conflict,
        ErrorType.Business => TarsErrorCodes.Business,
        _ => TarsErrorCodes.InternalServerError,
    };
}
