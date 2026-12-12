using Pottmayer.Tars.Core.Localization.Abstractions;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.Internal;

namespace Pottmayer.Tars.Web.Http;

/// <summary>
/// The spec's mapping (spec/http-responses.md): the error type decides the status, the error's
/// code goes out as <c>code</c>, and a validation error's metadata becomes <c>errors</c>.
/// </summary>
public sealed class DefaultHttpErrorMapper : IHttpErrorMapper
{
    private readonly IMessageProvider _messages;

    public DefaultHttpErrorMapper(IMessageProvider messages)
        => _messages = messages;

    public int MapToStatusCode(ErrorType errorType) => errorType switch
    {
        ErrorType.Validation   => 400,
        ErrorType.Unauthorized => 401,
        ErrorType.Forbidden    => 403,
        ErrorType.NotFound     => 404,
        ErrorType.Conflict     => 409,
        ErrorType.Business     => 422,
        _                      => 500
    };

    public HttpProblem Map(Error error)
    {
        var status = MapToStatusCode(error.Type);

        return new HttpProblem
        {
            Title  = TitleFor(status),
            Status = status,
            Detail = string.IsNullOrWhiteSpace(error.Message) ? _messages.Get(TarsHttpMessages.ForType(error.Type)) : error.Message,
            Code   = string.IsNullOrWhiteSpace(error.Code) ? FallbackCode(error.Type) : error.Code,
            Errors = BuildErrors(error)
        };
    }

    public HttpProblem Map(Exception exception)
        => new()
        {
            Title  = TitleFor(500),
            Status = 500,
            Detail = _messages.Get(TarsHttpMessages.InternalServerError),
            Code   = TarsErrorCodes.InternalServerError
        };

    /// <summary>The reason phrase, as RFC 9457 asks for <c>about:blank</c> problems.</summary>
    public static string TitleFor(int status) => status switch
    {
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        422 => "Unprocessable Content",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        _   => status >= 500 ? "Server Error" : "Client Error"
    };

    private static string FallbackCode(ErrorType type) => type switch
    {
        ErrorType.Validation   => TarsErrorCodes.Validation,
        ErrorType.Unauthorized => TarsErrorCodes.Unauthorized,
        ErrorType.Forbidden    => TarsErrorCodes.Forbidden,
        ErrorType.NotFound     => TarsErrorCodes.NotFound,
        ErrorType.Conflict     => TarsErrorCodes.Conflict,
        ErrorType.Business     => TarsErrorCodes.Business,
        _                      => TarsErrorCodes.InternalServerError
    };

    private static IReadOnlyList<HttpProblemError>? BuildErrors(Error error)
    {
        if (error.Type != ErrorType.Validation || error.Metadata is not { Count: > 0 })
            return null;

        return error.Metadata
            .Select(kv => new HttpProblemError(HttpProblemError.PointerFor(kv.Key), kv.Value?.ToString() ?? string.Empty))
            .ToList();
    }
}
