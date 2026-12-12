using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Web.Http.Abstractions;

/// <summary>
/// Turns errors and exceptions into Problem Details. Replace it to change the status of an error
/// type, the <c>type</c> URIs, or the text.
/// </summary>
public interface IHttpErrorMapper
{
    int MapToStatusCode(ErrorType errorType);
    HttpProblem Map(Error error);
    HttpProblem Map(Exception exception);
}
